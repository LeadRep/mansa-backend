'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { database } = require('../dist/configs/database/database');
const Users = require('../dist/models/Users').default;
const { CustomerPref } = require('../dist/models/CustomerPref');
const { Leads } = require('../dist/models/Leads');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const fullenrichModule = require('../dist/utils/fullenrichModule');
const releaseUtils = require('../dist/utils/fullenrichRelease');
const ingestion = require('../dist/utils/fullenrichIngestion');
const { getEnrichmentOptions, releaseFullenrichResults } = require('../dist/controllers/fullenrich/leadEnrichment');

const EMAIL = 'contact.work_emails';
const PHONE = 'contact.phones';
const transaction = { LOCK: { UPDATE: 'UPDATE', NO_KEY_UPDATE: 'NO KEY UPDATE' } };
const response = () => ({
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const makeJob = (id, leadId, status, fields = [EMAIL], extra = {}) => ({
  id, lead_ids: [leadId], status, release_request_id: null, release_lead_ids: [], processed_lead_ids: [],
  request_payload: { data: [{
    first_name: 'First', last_name: 'Last', domain: 'example.org',
    custom: { lead_id: leadId, job_id: id }, enrich_fields: fields,
  }] },
  async update(values, options) {
    assert.equal(options.transaction, transaction);
    Object.assign(this, values);
  },
  ...extra,
});

function phoneSetting(t, value) {
  const previous = process.env.FULLENRICH_DISABLE_PHONE_ENRICHMENT;
  process.env.FULLENRICH_DISABLE_PHONE_ENRICHMENT = value;
  t.after(() => {
    if (previous === undefined) delete process.env.FULLENRICH_DISABLE_PHONE_ENRICHMENT;
    else process.env.FULLENRICH_DISABLE_PHONE_ENRICHMENT = previous;
  });
}

/** Jobs are listed newest first, as the query returns them. */
function setup(t, { jobs = [], status = 'completed', foreignJobs = [], ready = [], leads = ['lead-1', 'lead-2', 'legacy'] } = {}) {
  phoneSetting(t, 'false');
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(fullenrichModule, 'getUserFullenrichOrganization', async () => ({ organization_id: 'org-1' }));
  t.mock.method(Users, 'findByPk', async () => ({}));
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: status }));
  t.mock.method(Leads, 'findAll', async ({ attributes, where }) => {
    assert.equal(where.owner_id, 'user-1');
    if (attributes) return leads.map((id) => ({ id }));
    return where.id[Op.in].map((id) => ({ toJSON: () => ({ id, email: 'found@example.org' }) }));
  });
  t.mock.method(releaseUtils, 'getLatestFullenrichJobsForLeads', async (userId, orgId, ids) => {
    assert.deepEqual([userId, orgId], ['user-1', 'org-1']);
    return jobs.filter((job) => job.lead_ids.some((id) => ids.includes(id)));
  });
  t.mock.method(releaseUtils, 'completeFullenrichReleaseRequest', async () => ({ complete: false, leadIds: ready }));
  t.mock.method(database, 'transaction', async (callback) => callback(transaction));
  t.mock.method(Job, 'findAll', async () => (foreignJobs.length ? [{ lead_ids: foreignJobs }] : []));
  const create = t.mock.method(Job, 'create', async (values) => ({ ...values }));
  const start = t.mock.method(ingestion, 'startPendingFullenrichJob', async () => true);
  const send = async (leadIds, fields) => {
    const res = response();
    await releaseFullenrichResults({ user: { id: 'user-1' }, body: { leadIds, ...(fields ? { fields } : {}) } }, res);
    return res;
  };
  const sent = () => (create.mock.calls[0]?.arguments[0].request_payload.data || [])
    .map((contact) => [contact.custom.lead_id, contact.enrich_fields]);
  return { create, start, send, sent };
}

test('only the chosen leads are searched, in one bulk request, for email by default', async (t) => {
  const jobs = [makeJob('j1', 'lead-1', 'NOT_STARTED'), makeJob('j2', 'lead-2', 'NOT_STARTED'), makeJob('j3', 'lead-3', 'NOT_STARTED')];
  const { create, start, send, sent } = setup(t, { jobs, leads: ['lead-1', 'lead-2', 'lead-3'] });
  const res = await send(['lead-1', 'lead-2']);
  assert.equal(res.statusCode, 200);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(start.mock.callCount(), 1);
  const batch = start.mock.calls[0].arguments[0];
  assert.equal(batch.status, 'PENDING_START');
  assert.deepEqual(sent(), [['lead-1', [EMAIL]], ['lead-2', [EMAIL]]]);
  assert.ok(batch.request_payload.data.every((contact) => contact.custom.job_id === batch.id));
  assert.deepEqual(batch.release_lead_ids, ['lead-1', 'lead-2']);
  assert.deepEqual(jobs.map((job) => job.status), ['SUPERSEDED', 'SUPERSEDED', 'NOT_STARTED']);
  assert.deepEqual(res.body.data.pendingLeadIds, ['lead-1', 'lead-2']);
});

for (const [fields, expected] of [[['phone'], [PHONE]], [['phone', 'email'], [EMAIL, PHONE]]]) {
  test(`${fields.join(' and ')} can be requested`, async (t) => {
    const { send, sent } = setup(t, { jobs: [makeJob('j1', 'lead-1', 'NOT_STARTED')] });
    assert.equal((await send(['lead-1'], fields)).statusCode, 200);
    assert.deepEqual(sent(), [['lead-1', expected]]);
  });
}

test('a value already searched or being searched is never paid for twice', async (t) => {
  const draft = makeJob('d', 'lead-1', 'SUPERSEDED');
  const done = makeJob('e', 'lead-1', 'FINISHED', [EMAIL], { results_ingested_at: new Date(), release_request_id: 'r0', release_lead_ids: ['lead-1'] });
  const { send, sent, create } = setup(t, { jobs: [done, draft], ready: ['lead-1'] });
  let res = await send(['lead-1'], ['email', 'phone']);
  assert.deepEqual(sent(), [['lead-1', [PHONE]]]);
  assert.deepEqual(res.body.data.revealedLeadIds, ['lead-1']);
  assert.equal(done.release_request_id, 'r0');

  create.mock.resetCalls();
  done.status = 'IN_PROGRESS';
  done.results_ingested_at = null;
  res = await send(['lead-1'], ['email']);
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual([res.body.data.complete, res.body.data.pendingLeadIds], [false, ['lead-1']]);

  // Its own result arrived although the job is still running.
  done.processed_lead_ids = ['lead-1'];
  res = await send(['lead-1'], ['email']);
  assert.equal(create.mock.callCount(), 0);
  assert.equal(res.body.data.complete, true);
});

test('a failed search can be tried again, but not one FullEnrich may have accepted', async (t) => {
  const jobs = [makeJob('j1', 'lead-1', 'CREDITS_INSUFFICIENT'), makeJob('j2', 'lead-2', 'UNKNOWN')];
  const { send, sent } = setup(t, { jobs });
  const res = await send(['lead-1', 'lead-2']);
  assert.deepEqual(sent(), [['lead-1', [EMAIL]]]);
  assert.deepEqual(res.body.data.skippedLeadIds, ['lead-2']);
});

test('a lead without enough information is skipped and does not block the others', async (t) => {
  const bad = makeJob('j1', 'lead-1', 'NOT_STARTED');
  bad.request_payload.data[0] = { first_name: 'Only', custom: { lead_id: 'lead-1' }, enrich_fields: [EMAIL] };
  const { send, sent } = setup(t, { jobs: [bad, makeJob('j2', 'lead-2', 'NOT_STARTED')] });
  const res = await send(['lead-1', 'lead-2']);
  assert.equal(bad.status, 'FAILED');
  assert.deepEqual(sent(), [['lead-2', [EMAIL]]]);
  assert.deepEqual(res.body.data.skippedLeadIds, ['lead-1']);
});

test('results fetched earlier are shown on request without a new search', async (t) => {
  const early = makeJob('j1', 'lead-1', 'FINISHED', [EMAIL], { results_ingested_at: new Date() });
  const { create, send } = setup(t, { jobs: [early], ready: ['lead-1'] });
  const res = await send(['lead-1']);
  assert.equal(create.mock.callCount(), 0);
  assert.deepEqual(early.release_lead_ids, ['lead-1']);
  assert.deepEqual(res.body.data.leads, [{ id: 'lead-1', email: 'found@example.org' }]);
});

test('leads without jobs need no request', async (t) => {
  const { create, send } = setup(t);
  const res = await send(['legacy']);
  assert.deepEqual([res.statusCode, res.body.data.complete, res.body.data.pendingLeadIds], [200, true, []]);
  assert.equal(create.mock.callCount(), 0);
});

test('requests are refused for other leads, bad fields, foreign jobs and during generation', async (t) => {
  const jobs = [makeJob('j1', 'lead-1', 'NOT_STARTED')];
  const { create, send } = setup(t, { jobs, foreignJobs: ['legacy'] });
  assert.equal((await send(['lead-1', 'not-owned'])).statusCode, 400);
  for (const fields of [[], ['fax'], ['toString'], 'email']) assert.equal((await send(['lead-1'], fields)).statusCode, 400);
  const foreign = await send(['lead-1', 'legacy']);
  assert.equal(foreign.statusCode, 409);
  assert.match(foreign.body.message, /another organization/);
  Job.findAll.mock.mockImplementation(async () => []);
  CustomerPref.findOne.mock.mockImplementation(async () => ({ leadsGenerationStatus: 'ongoing' }));
  assert.equal((await send(['lead-1', 'legacy'])).statusCode, 409);
  assert.equal(create.mock.callCount(), 0);
});

test('phone search follows its switch', async (t) => {
  const { create, send } = setup(t, { jobs: [makeJob('j1', 'lead-1', 'NOT_STARTED')] });
  const options = async () => {
    const res = response();
    await getEnrichmentOptions({ user: { id: 'user-1' } }, res);
    return res.body.data;
  };
  assert.deepEqual(await options(), { fields: ['email', 'phone'], credits: { email: 1, phone: 10 } });
  phoneSetting(t, 'true');
  assert.deepEqual((await options()).fields, ['email']);
  assert.equal((await send(['lead-1'], ['phone'])).statusCode, 400);
  assert.equal(create.mock.callCount(), 0);
});
