'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { database } = require('../dist/configs/database/database');
const { CustomerPref } = require('../dist/models/CustomerPref');
const { Leads } = require('../dist/models/Leads');
const Users = require('../dist/models/Users').default;
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const fullenrichModule = require('../dist/utils/fullenrichModule');
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const evaluation = require('../dist/controllers/leadGenV2/evaluateLeads');
const buildLeads = require('../dist/controllers/leadGenV2/buildUserLeads');
const leadGenLogger = require('../dist/utils/leadGenLogger');
const socket = require('../dist/utils/socket');
const { fullenrichLeadGen } = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const { updateCustomerPref } = require('../dist/controllers/usersControllers/updateCustomerPref');
const { refreshLeads } = require('../dist/controllers/usersControllers/refreshLeads');
const selector = require('../dist/controllers/leadsController/leadGenSelector');
const migration = require('../migrations/20261223120000_add_fullenrich_search_state');

test('pagination migration adds and removes both columns in a transaction', async () => {
  const calls = [];
  const transaction = {};
  const queryInterface = {
    sequelize: { transaction: async (callback) => callback(transaction) },
    addColumn: async (...args) => calls.push(['add', ...args]),
    removeColumn: async (...args) => calls.push(['remove', ...args]),
  };
  await migration.up(queryInterface, { JSONB: 'jsonb', UUID: 'uuid' });
  assert.deepEqual(calls, [
    ['add', 'CustomerPrefs', 'fullenrich_search_state', { type: 'jsonb', allowNull: true }, { transaction }],
    ['add', 'Leads', 'fullenrich_search_cycle_id', { type: 'uuid', allowNull: true }, { transaction }],
  ]);
  calls.length = 0;
  await migration.down(queryInterface);
  assert.deepEqual(calls, [
    ['remove', 'Leads', 'fullenrich_search_cycle_id', { transaction }],
    ['remove', 'CustomerPrefs', 'fullenrich_search_state', { transaction }],
  ]);
});

test('generation prepares contact jobs without starting paid enrichment', async (t) => {
  const previousWebhook = process.env.FULLENRICH_WEBHOOK_URL;
  process.env.FULLENRICH_WEBHOOK_URL = 'https://example.org/webhook';
  t.after(() => {
    if (previousWebhook === undefined) delete process.env.FULLENRICH_WEBHOOK_URL;
    else process.env.FULLENRICH_WEBHOOK_URL = previousWebhook;
  });

  const pref = {
    leadsGenerationStatus: 'not_started',
    ICP: {},
    BP: {},
    async save() {},
    async update(values) { Object.assign(this, values); },
  };
  let prepared;
  const preparedPromise = new Promise((resolve) => { prepared = resolve; });
  let finish;
  const saveDraft = new Promise((resolve) => { finish = resolve; });
  let job;

  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(CustomerPref, 'findOne', async () => pref);
  t.mock.method(CustomerPref, 'update', async () => [1]);
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'org-1' }));
  t.mock.method(Leads, 'findAll', async () => []);
  t.mock.method(Leads, 'count', async () => 0);
  t.mock.method(Leads, 'bulkCreate', async () => [{ id: 'lead-1' }]);
  t.mock.method(fullenrichService, 'searchPeople', async () => ({
    data: { people: [{ id: 'person-1' }] },
  }));
  t.mock.method(evaluation, 'evaluateLeads', async () => []);
  t.mock.method(buildLeads, 'buildUserLeads', () => [{ id: 'lead-1' }]);
  t.mock.method(leadGenLogger, 'getLeadGenLogger', () => ({ info() {}, warn() {}, error() {} }));
  t.mock.method(socket, 'emitLeadUpdate', () => {});
  t.mock.method(Job, 'create', async (values) => {
    job = {
      ...values,
      async update(changes) { Object.assign(this, changes); },
    };
    prepared();
    await saveDraft;
    return job;
  });
  t.mock.method(Job, 'findByPk', async () => job);
  t.mock.method(database, 'transaction', async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
  const start = t.mock.method(fullenrichService, 'startBulkEnrichment', async () => {
    throw new Error('Generation must not start paid enrichment');
  });

  const run = fullenrichLeadGen('user-1', 1, false, true);
  await preparedPromise;
  assert.equal(pref.leadsGenerationStatus, 'ongoing');
  assert.equal(job.status, 'NOT_STARTED');
  assert.deepEqual(job.request_payload.data[0].enrich_fields, ['contact.work_emails']);
  assert.equal(start.mock.calls.length, 0);
  finish();
  await run;
  assert.equal(pref.leadsGenerationStatus, 'completed');
  assert.match(job.enrichment_id, /^starting-/);
  assert.equal(start.mock.calls.length, 0);
});

function setupPagination(t, searchPeople) {
  const pref = {
    ICP: { industry: 'IT Services and IT Consulting' },
    BP: { role: 'Director' },
    fullenrichSearchState: null,
    async save() {},
    async update(values) { Object.assign(this, values); },
  };
  const leads = [];
  const payloads = [];
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(CustomerPref, 'findOne', async () => pref);
  t.mock.method(CustomerPref, 'update', async (values) => { Object.assign(pref, values); return [1]; });
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'org-1' }));
  t.mock.method(Leads, 'findAll', async ({ where }) => leads.filter((lead) => {
    if (!where[Op.or]) return true;
    return lead.status === 'new' || lead.fullenrichSearchCycleId === where[Op.or][1].fullenrichSearchCycleId;
  }));
  t.mock.method(Leads, 'count', async () => leads.filter((lead) => lead.status === 'new').length);
  t.mock.method(Leads, 'update', async (_values, { where }) => {
    for (const lead of leads) if (!where.status || lead.status === where.status) lead.status = 'viewed';
  });
  t.mock.method(Leads, 'bulkCreate', async (values) => {
    const created = values.map((value) => ({ ...value, id: `lead-${leads.length + 1}`, createdAt: new Date() }));
    leads.push(...created);
    return created;
  });
  t.mock.method(Job, 'create', async (values) => values);
  t.mock.method(database, 'transaction', async (callback) => callback({ LOCK: { UPDATE: 'UPDATE' } }));
  t.mock.method(fullenrichService, 'searchPeople', async (payload) => {
    payloads.push(payload);
    return searchPeople(payload);
  });
  t.mock.method(evaluation, 'evaluateLeads', async (_pref, people) => people.map(({ id }) => ({ id })));
  t.mock.method(buildLeads, 'buildUserLeads', (_user, people) =>
    people.map(({ id }) => ({ external_id: id, status: 'new' })));
  t.mock.method(leadGenLogger, 'getLeadGenLogger', () => ({ info() {}, warn() {}, error() {} }));
  t.mock.method(socket, 'emitLeadUpdate', () => {});
  t.mock.method(socket, 'emitLeadExpansionPrompt', () => {});
  t.mock.method(socket, 'emitLeadGenerationStatus', () => {});
  return { pref, leads, payloads };
}

test('refresh resumes the saved cursor and stops requesting after exhaustion', async (t) => {
  const { pref, leads, payloads } = setupPagination(t, async (payload) => ({
    data: payload.search_after
      ? { people: [{ id: 'person-2' }], metadata: {} }
      : { people: [{ id: 'person-1' }], metadata: { search_after: 'next-page' } },
  }));
  await fullenrichLeadGen('user-1', 1, false, true);
  assert.equal(pref.fullenrichSearchState.cursor, 'next-page');
  await fullenrichLeadGen('user-1', 1, true, true);
  assert.equal(payloads[1].search_after, 'next-page');
  assert.equal(payloads[1].limit, 1);
  assert.deepEqual(leads.map((lead) => lead.external_id), ['person-1', 'person-2']);
  assert.equal(pref.fullenrichSearchState.exhausted, true);
  await fullenrichLeadGen('user-1', 1, true, true);
  assert.equal(payloads.length, 2);
});

test('the refresh endpoint continues the previous FullEnrich search', async (t) => {
  const { pref, payloads } = setupPagination(t, async (payload) => ({
    data: {
      people: Array.from({ length: payload.limit }, (_, index) => ({
        id: `${payload.search_after ? 'second' : 'first'}-${index}`,
      })),
      metadata: payload.search_after ? {} : { search_after: 'next-page' },
    },
  }));
  pref.refreshLeads = 40;
  Users.findByPk.mock.mockImplementation(async () => ({
    organization_id: 'org-1', organization: { plan: 'paid' },
  }));
  await fullenrichLeadGen('user-1', 20, false, true);
  let generation;
  t.mock.method(selector, 'runLeadGeneration', (...args) => {
    generation = fullenrichLeadGen(...args);
    return generation;
  });
  const response = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await refreshLeads({ user: { id: 'user-1' }, organization: { organization_id: 'org-1', plan: 'paid', features: new Set(['fullenrich']) } }, response);
  assert.equal(response.statusCode, 200);
  await generation;
  assert.equal(payloads[1].search_after, 'next-page');
  assert.equal(payloads[1].limit, 20);
});

for (const field of ['ICP', 'BP']) {
  test(`changed ${field} restarts at page zero and may return historical leads`, async (t) => {
    const { pref, leads, payloads } = setupPagination(t, async () => ({
      data: { people: [{ id: 'person-1' }], metadata: { search_after: 'next-page' } },
    }));
    await fullenrichLeadGen('user-1', 1, false, true);
    pref[field] = field === 'ICP' ? { industry: 'Financial Services' } : { role: 'Manager' };
    await fullenrichLeadGen('user-1', 1, true, true);
    assert.equal(payloads[1].search_after, undefined);
    assert.deepEqual(leads.map((lead) => lead.external_id), ['person-1', 'person-1']);
    assert.deepEqual(pref.fullenrichSearchState[field.toLowerCase()], pref[field]);
    assert.ok(pref.fullenrichSearchState.cycleId);
  });
}

test('failed evaluation does not advance the saved cursor', async (t) => {
  const { pref, leads, payloads } = setupPagination(t, async () => ({
    data: { people: [{ id: 'person-1' }], metadata: { search_after: 'next-page' } },
  }));
  evaluation.evaluateLeads.mock.mockImplementation(async () => []);
  buildLeads.buildUserLeads.mock.mockImplementation(() => []);
  assert.equal(await fullenrichLeadGen('user-1', 1, false, true), null);
  assert.equal(pref.fullenrichSearchState, null);
  assert.equal(leads.length, 0);
  evaluation.evaluateLeads.mock.mockImplementation(async (_pref, people) => people.map(({ id }) => ({ id })));
  buildLeads.buildUserLeads.mock.mockImplementation((_user, people) =>
    people.map(({ id }) => ({ external_id: id, status: 'new' })));
  await fullenrichLeadGen('user-1', 1, false, true);
  assert.equal(payloads[1].search_after, undefined);
  assert.equal(pref.fullenrichSearchState.cursor, 'next-page');
});

test('a profile changed while searching does not save stale leads or cursor', async (t) => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const { pref, leads } = setupPagination(t, async () => {
    await wait;
    return { data: { people: [{ id: 'person-1' }], metadata: { search_after: 'next-page' } } };
  });
  const run = fullenrichLeadGen('user-1', 1, false, true);
  await new Promise((resolve) => setImmediate(resolve));
  pref.BP = { role: 'Manager' };
  release();
  assert.equal(await run, null);
  assert.equal(leads.length, 0);
  assert.equal(pref.fullenrichSearchState, null);
});

test('after a profile change, historical leads can return once but not repeat within the new cycle', async (t) => {
  const { pref, leads, payloads } = setupPagination(t, async (payload) => {
    if (payload.search_after === 'second-page') {
      return { data: { people: [{ id: 'person-2' }], metadata: {} } };
    }
    return { data: {
      people: [{ id: 'person-1' }],
      metadata: { search_after: payload.search_after ? 'second-page' : 'first-page' },
    } };
  });
  leads.push({ external_id: 'person-1', status: 'viewed', fullenrichSearchCycleId: null });
  pref.fullenrichSearchState = {
    icp: { industry: 'Old industry' }, bp: pref.BP, cursor: 'old-cursor',
    exhausted: false, cycleId: null,
  };
  await fullenrichLeadGen('user-1', 1, true, true);
  assert.deepEqual(leads.map((lead) => lead.external_id), ['person-1', 'person-1']);
  await fullenrichLeadGen('user-1', 1, true, true);
  assert.deepEqual(payloads.map((payload) => payload.search_after), [undefined, 'first-page', 'second-page']);
  assert.deepEqual(leads.map((lead) => lead.external_id), ['person-1', 'person-1', 'person-2']);
});

test('a stale failed search does not overwrite the new profile generation status', async (t) => {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const { pref } = setupPagination(t, async () => {
    await wait;
    throw new Error('provider unavailable');
  });
  const run = fullenrichLeadGen('user-1', 1, false, true);
  await new Promise((resolve) => setImmediate(resolve));
  pref.BP = { role: 'Manager' };
  pref.leadsGenerationStatus = 'not_started';
  release();
  assert.equal(await run, null);
  assert.equal(pref.leadsGenerationStatus, 'not_started');
});

test('changing a legacy profile makes historical leads eligible on the first new search', async (t) => {
  const { pref, leads } = setupPagination(t, async () => ({
    data: { people: [{ id: 'person-1' }], metadata: {} },
  }));
  leads.push({ external_id: 'person-1', status: 'viewed', fullenrichSearchCycleId: null });
  Users.findByPk.mock.mockImplementation(async () => ({
    organization_id: 'org-1', organization: { plan: 'paid' },
  }));
  t.mock.method(selector, 'runLeadGeneration', async () => null);
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await updateCustomerPref({
    user: { id: 'user-1' }, organization: { organization_id: 'org-1', plan: 'paid', features: new Set(['fullenrich']) },
    body: { ICP: { industry: 'Financial Services' }, BP: pref.BP },
  }, response);
  assert.equal(response.statusCode, 200);
  await fullenrichLeadGen('user-1', 1, true, true);
  assert.deepEqual(leads.map((lead) => lead.external_id), ['person-1', 'person-1']);
});
