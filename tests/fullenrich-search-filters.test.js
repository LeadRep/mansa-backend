'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildFullenrichSearchPayload } = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const { updateCustomerPref } = require('../dist/controllers/usersControllers/updateCustomerPref');
const admin = require('../dist/controllers/adminControllers/users');
const { getFullenrichSearchFilters } = require('../dist/utils/fullenrichSearchFilters');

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
