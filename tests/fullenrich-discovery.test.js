'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Companies = require('../dist/models/Companies').default;
const moduleGate = require('../dist/utils/fullenrichModule');
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const { searchFullenrichCompanies } = require('../dist/controllers/fullenrich/fullenrichCompanySearch');
const { searchCompanyPeople } = require('../dist/controllers/usersControllers/companyPeople');
const { generateLeadsAdmin } = require('../dist/controllers/adminControllers/generateLeads');

const response = () => ({
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test('company discovery maps provider filters and persists provider identity', async (t) => {
  const search = t.mock.method(fullenrichService, 'searchCompanies', async () => ({ data: {
    companies: [{ id: 'fe-1', name: 'Example', domain: 'example.org', revenue: { range: '$1M-$10M' } }],
    metadata: { total: 1 },
  } }));
  t.mock.method(Companies, 'findOrCreate', async ({ where, defaults }) => {
    assert.equal(where.fullenrich_id, 'fe-1');
    assert.equal(defaults.organization_revenue_printed, '$1M-$10M');
    return [{ id: 'local-1', ...defaults }, true];
  });
  const result = await searchFullenrichCompanies({
    search: 'Example', industry: '', city: '', country: 'France',
    minEmployees: 10, maxEmployees: 50, minRevenue: 2000000, maxRevenue: 3000000,
  }, 20, 0);
  const payload = search.mock.calls[0].arguments[0];
  assert.deepEqual(payload.headcounts, [{ min: 10, max: 50, exclude: false }]);
  assert.deepEqual(payload.revenue_ranges, [{ value: '$1M-$10M', exclude: false }]);
  assert.equal(payload.headquarters_locations[0].value, 'France');
  assert.equal(result.companies[0].id, 'local-1');
});

test('company people search uses provider company identity and supported filters', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Companies, 'findByPk', async () => ({ fullenrich_id: 'company-fe-id' }));
  const search = t.mock.method(fullenrichService, 'searchPeople', async () => ({ data: {
    people: [{ id: 'person-1', first_name: 'First', employment: { current: { company: { name: 'Example' } } } }],
    metadata: { total: 1 },
  } }));
  const res = response();
  await searchCompanyPeople({
    user: { id: 'user-1' }, params: { companyId: 'company-1' },
    query: { seniority: 'director', department: 'Sales' },
  }, res);
  assert.equal(res.statusCode, 200);
  const payload = search.mock.calls[0].arguments[0];
  assert.equal(payload.current_company_ids[0].value, 'company-fe-id');
  assert.equal(payload.current_position_seniority_level[0].value, 'Director');
  assert.equal(payload.current_position_job_functions[0].value, 'Sales');
  assert.equal(res.body.data.people[0].email, null);
});

test('admin search uses cursor pagination and rejects unsupported seniority', async (t) => {
  const search = t.mock.method(fullenrichService, 'searchPeople', async (payload) => payload.search_after
    ? { data: { people: [{ id: 'p2', full_name: 'Two' }], metadata: { total: 2 } } }
    : { data: { people: [{ id: 'p1', full_name: 'One' }], metadata: { total: 2, search_after: 'cursor' } } });
  const bad = response();
  await generateLeadsAdmin({ body: { titles: ['Director'], locations: ['France'], person_seniorities: ['intern'] } }, bad);
  assert.equal(bad.statusCode, 400);
  assert.equal(search.mock.calls.length, 0);
  const res = response();
  await generateLeadsAdmin({ body: { titles: ['Director'], locations: ['France'], numberOfLeads: 2, person_seniorities: ['director'] } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.data.map((person) => person.id), ['p1', 'p2']);
  assert.equal(search.mock.calls[1].arguments[0].search_after, 'cursor');
  assert.equal(res.body.data[0]['E-mail'], '');
});
