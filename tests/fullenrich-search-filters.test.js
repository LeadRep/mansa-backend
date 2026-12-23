'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFullenrichSearchPayload } = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const { updateCustomerPref } = require('../dist/controllers/usersControllers/updateCustomerPref');
const admin = require('../dist/controllers/adminControllers/users');
const { getFullenrichSearchFilters } = require('../dist/utils/fullenrichSearchFilters');
const { FULLENRICH_FUNCTIONS } = require('../dist/utils/fullenrichFilterValues');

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
    /Invalid FullEnrich function selection/
  );
  assert.throws(
    () => getFullenrichSearchFilters({ fullenrich_company_types: 'Privately Held' }, {}),
    /Invalid FullEnrich company type selection/
  );

  let status;
  let body;
  const response = {
    status(code) { status = code; return this; },
    json(value) { body = value; return this; },
  };
  await updateCustomerPref({
    user: { id: 'user-1' },
    body: { ICP: {}, BP: { fullenrich_subfunctions: ['Unknown'] } },
  }, response);
  assert.equal(status, 400);
  assert.match(body.message, /Invalid FullEnrich subfunction selection/);

  await admin.updateCustomerPref({
    params: { userId: 'user-1' },
    body: { ICP: { fullenrich_company_types: ['Unknown'] } },
  }, response);
  assert.equal(status, 400);
  assert.match(body.message, /Invalid FullEnrich company type selection/);
});
