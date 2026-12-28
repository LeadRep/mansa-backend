'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFullenrichSearchPayload } = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const { updateCustomerPref } = require('../dist/controllers/usersControllers/updateCustomerPref');
const admin = require('../dist/controllers/adminControllers/users');
const { getFullenrichSearchFilters } = require('../dist/utils/fullenrichSearchFilters');
const { FULLENRICH_FUNCTIONS } = require('../dist/utils/fullenrichFilterValues');
const Users = require('../dist/models/Users').default;
const { CustomerPref } = require('../dist/models/CustomerPref');
const { Leads } = require('../dist/models/Leads');
const selector = require('../dist/controllers/leadsController/leadGenSelector');

test('legacy profiles do not implicitly gain new search restrictions', () => {
  const payload = buildFullenrichSearchPayload({
    ICP: { fullenrich_company_types: [] },
    BP: { department: 'Sales' },
  });
  assert.deepEqual(payload, { limit: 100, offset: 0 });
});

test('selected canonical filters are sent with FullEnrich search field names', () => {
  const payload = buildFullenrichSearchPayload({
    ICP: { fullenrich_company_types: ['Privately Held', 'Public Company'] },
    BP: {
      fullenrich_functions: ['Sales', 'Software & Data', 'Sales'],
      fullenrich_subfunctions: ['Account Management', 'Backend Engineering'],
    },
  });
  const filter = (value) => ({ value, exact_match: true, exclude: false });
  assert.deepEqual(payload.current_company_types, [filter('Privately Held'), filter('Public Company')]);
  assert.deepEqual(payload.current_position_job_functions, [filter('Sales'), filter('Software & Data')]);
  assert.deepEqual(payload.current_position_sub_functions, [filter('Account Management'), filter('Backend Engineering')]);
});

test('hierarchical selections use subfunctions only for a partial single function', () => {
  const filter = (value) => ({ value, exact_match: true, exclude: false });
  const build = (functions, subfunctions) => buildFullenrichSearchPayload({
    ICP: {},
    BP: {
      fullenrich_filter_mode: 'hierarchical',
      fullenrich_functions: functions,
      fullenrich_subfunctions: subfunctions,
    },
  });
  const partial = build(['Sales'], ['Account Management']);
  assert.equal(partial.current_position_job_functions, undefined);
  assert.deepEqual(partial.current_position_sub_functions, [filter('Account Management')]);

  const full = build(['Sales'], FULLENRICH_FUNCTIONS.Sales);
  assert.deepEqual(full.current_position_job_functions, [filter('Sales')]);
  assert.equal(full.current_position_sub_functions, undefined);

  const whole = build(['Sales'], []);
  assert.deepEqual(whole.current_position_job_functions, [filter('Sales')]);
  assert.equal(whole.current_position_sub_functions, undefined);

  const multiple = build(['Sales', 'Marketing'], []);
  assert.deepEqual(multiple.current_position_job_functions, [filter('Sales'), filter('Marketing')]);
  assert.equal(multiple.current_position_sub_functions, undefined);
  assert.deepEqual(build([], []), { limit: 100, offset: 0 });
});

test('hierarchical selections reject multiple functions with subfunctions', () => {
  const invalid = (functions, subfunctions) => ({
    fullenrich_filter_mode: 'hierarchical',
    fullenrich_functions: functions,
    fullenrich_subfunctions: subfunctions,
  });
  assert.throws(
    () => getFullenrichSearchFilters({}, invalid(['Sales', 'Marketing'], ['Account Management'])),
    /only be selected within one/
  );
  assert.throws(
    () => getFullenrichSearchFilters({}, invalid(['Sales'], ['Backend Engineering'])),
    /only be selected within one/
  );
  assert.throws(
    () => getFullenrichSearchFilters({}, invalid([], ['Account Management'])),
    /only be selected within one/
  );
});

test('invalid saved filters are rejected rather than silently broadening searches', async () => {
  assert.throws(
    () => getFullenrichSearchFilters({}, { fullenrich_functions: ['Not a function'] }),
    /Invalid function selection/
  );
  assert.throws(
    () => getFullenrichSearchFilters({ fullenrich_company_types: 'Privately Held' }, {}),
    /Invalid company type selection/
  );

  let status;
  let body;
  const response = {
    status(code) { status = code; return this; },
    json(value) { body = value; return this; },
  };
  await updateCustomerPref({
    user: { id: 'user-1' }, organization: { organization_id: 'org-1', plan: 'paid', features: new Set(['fullenrich']) },
    body: { ICP: {}, BP: { fullenrich_subfunctions: ['Unknown'] } },
  }, response);
  assert.equal(status, 400);
  assert.match(body.message, /Invalid subfunction selection/);

  await admin.updateCustomerPref({
    params: { userId: 'user-1' },
    body: { ICP: { fullenrich_company_types: ['Unknown'] } },
  }, response);
  assert.equal(status, 400);
  assert.match(body.message, /Invalid company type selection/);
});

test('profile updates reset the cursor only when ICP or BP actually changes', async (t) => {
  const state = { cursor: 'saved-cursor' };
  const pref = {
    ICP: { industry: 'Finance', company_size: 'small' },
    BP: { role: 'Director' },
    fullenrichSearchState: state,
    async update(values) { Object.assign(this, values); },
  };
  t.mock.method(CustomerPref, 'findOne', async () => pref);
  t.mock.method(Leads, 'update', async () => [0]);
  const generate = t.mock.method(selector, 'runLeadGeneration', async () => null);
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  await updateCustomerPref({
    user: { id: 'user-1' }, organization: { organization_id: 'org-1', plan: 'paid', features: new Set(['fullenrich']) },
    body: { ICP: { company_size: 'small', industry: 'Finance' }, BP: { role: 'Director' } },
  }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(pref.fullenrichSearchState, state);
  assert.equal(generate.mock.calls.length, 0);

  await updateCustomerPref({
    user: { id: 'user-1' }, organization: { organization_id: 'org-1', plan: 'paid', features: new Set(['fullenrich']) },
    body: { ICP: pref.ICP, BP: { role: 'Manager' } },
  }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(pref.fullenrichSearchState.cursor, null);
  assert.equal(pref.fullenrichSearchState.exhausted, false);
  assert.ok(pref.fullenrichSearchState.cycleId);
  assert.deepEqual(pref.fullenrichSearchState.bp, { role: 'Manager' });
  assert.equal(generate.mock.calls.length, 1);
});

test('admin profile changes start a new search cycle even without prior search state', async (t) => {
  const pref = {
    ICP: { industry: 'Finance' },
    BP: { role: 'Director' },
    fullenrichSearchState: null,
    async update(values) { Object.assign(this, values); },
  };
  t.mock.method(CustomerPref, 'findOne', async () => pref);
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  await admin.updateCustomerPref({
    params: { userId: 'user-1' },
    body: { ICP: { industry: 'Technology' } },
  }, response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(pref.fullenrichSearchState.icp, { industry: 'Technology' });
  assert.deepEqual(pref.fullenrichSearchState.bp, { role: 'Director' });
  assert.ok(pref.fullenrichSearchState.cycleId);
  assert.equal(pref.fullenrichSearchState.cursor, null);
});
