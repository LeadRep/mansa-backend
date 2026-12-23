'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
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
  };
  let prepared;
  const preparedPromise = new Promise((resolve) => { prepared = resolve; });
  let finish;
  const saveDraft = new Promise((resolve) => { finish = resolve; });
  let job;

  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(CustomerPref, 'findOne', async () => pref);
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
