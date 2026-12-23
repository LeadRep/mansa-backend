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
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const releaseUtils = require('../dist/utils/fullenrichRelease');
const ingestion = require('../dist/utils/fullenrichIngestion');
const { releaseFullenrichResults } = require('../dist/controllers/fullenrich/fullenrichController');

const transaction = { LOCK: { UPDATE: 'UPDATE' } };
const request = (leadIds) => ({ user: { id: 'user-1' }, body: { leadIds } });
const response = () => ({
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

function setup(t, { jobs = [], status = 'completed', complete = false, foreignJobs = [] } = {}) {
  const updates = [];
  const job = {
    id: 'job-1',
    lead_ids: ['managed'],
    release_request_id: null,
    update: async (values, options) => {
      assert.equal(options.transaction, transaction);
      updates.push(values);
      Object.assign(job, values);
    },
  };
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(fullenrichModule, 'getUserFullenrichOrganization', async () => ({ organization_id: 'org-1' }));
  t.mock.method(Users, 'findByPk', async () => ({}));
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: status }));
  t.mock.method(Leads, 'findAll', async ({ attributes, where }) => {
    assert.equal(where.owner_id, 'user-1');
    if (attributes) return [{ id: 'managed' }, { id: 'legacy' }];
    assert.deepEqual(where.id[Op.in], ['managed']);
    return [{ toJSON: () => ({ id: 'managed', email: 'found@example.org' }) }];
  });
  t.mock.method(releaseUtils, 'getLatestFullenrichJobsForLeads', async (userId, orgId, ids) => {
    assert.equal(userId, 'user-1');
    assert.equal(orgId, 'org-1');
    assert.deepEqual(ids, ['managed', 'legacy']);
    return jobs.length ? [job] : [];
  });
  t.mock.method(database, 'transaction', async (callback) => callback(transaction));
  const create = t.mock.method(Job, 'create', async (values) => ({ ...values }));
  t.mock.method(fullenrichService, 'startBulkEnrichment', async () => {
    throw new Error('release must not start provider enrichment');
  });
  t.mock.method(Job, 'findAll', async ({ where }) => {
    if (where.lead_ids) {
      assert.equal(where.user_id, 'user-1');
      return foreignJobs.length ? [{ lead_ids: foreignJobs }] : [];
    }
    assert.deepEqual(where.id[Op.in], ['job-1']);
    return [job];
  });
  t.mock.method(releaseUtils, 'completeFullenrichReleaseRequest', async () => ({
    complete,
    leadIds: complete ? ['managed'] : [],
  }));
  return { updates, job, create };
}

test('confirmed release starts only previously unstarted contact jobs', async (t) => {
  const { job, create } = setup(t, { jobs: ['managed'] });
  job.status = 'NOT_STARTED';
  job.request_payload = { data: [{
    first_name: 'First', last_name: 'Last', domain: 'example.org',
    custom: { lead_id: 'managed', job_id: job.id },
    enrich_fields: ['contact.work_emails'],
  }] };
  const start = t.mock.method(ingestion, 'startPendingFullenrichJob', async () => true);
  const res = response();
  await releaseFullenrichResults(request(['managed', 'legacy']), res);
  assert.equal(res.statusCode, 200);
  assert.equal(job.status, 'SUPERSEDED');
  assert.equal(create.mock.calls.length, 1);
  assert.equal(start.mock.calls.length, 1);
  const batch = start.mock.calls[0].arguments[0];
  assert.equal(batch.status, 'PENDING_START');
  assert.equal(batch.request_payload.data[0].custom.job_id, batch.id);
  assert.deepEqual(batch.release_lead_ids, ['managed']);
});

test('confirmed release combines multiple prepared leads into one bulk request', async (t) => {
  const { job, create } = setup(t, { jobs: ['managed'] });
  const makeDraft = (id, leadId) => ({
    id, lead_ids: [leadId], status: 'NOT_STARTED', release_request_id: null,
    request_payload: { data: [{
      first_name: 'First', last_name: 'Last', domain: 'example.org',
      custom: { lead_id: leadId, job_id: id }, enrich_fields: ['contact.work_emails'],
    }] },
    async update(values) { Object.assign(this, values); },
  });
  Object.assign(job, makeDraft('job-1', 'managed'));
  const second = makeDraft('job-2', 'managed-2');
  Leads.findAll.mock.mockImplementation(async () => [{ id: 'managed' }, { id: 'managed-2' }]);
  releaseUtils.getLatestFullenrichJobsForLeads.mock.mockImplementation(async () => [job, second]);
  Job.findAll.mock.mockImplementation(async () => [job, second]);
  const start = t.mock.method(ingestion, 'startPendingFullenrichJob', async () => true);
  const res = response();
  await releaseFullenrichResults(request(['managed', 'managed-2']), res);
  assert.equal(res.statusCode, 200);
  assert.equal(create.mock.calls.length, 1);
  assert.equal(start.mock.calls.length, 1);
  assert.deepEqual(start.mock.calls[0].arguments[0].lead_ids, ['managed', 'managed-2']);
  assert.equal(start.mock.calls[0].arguments[0].request_payload.data.length, 2);
});

test('jobless current leads do not require a release or create enrichment jobs', async (t) => {
  const { updates } = setup(t);
  const res = response();
  await releaseFullenrichResults(request(['managed', 'legacy']), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.complete, true);
  assert.deepEqual(res.body.data.pendingLeadIds, []);
  assert.deepEqual(res.body.data.revealedLeadIds, []);
  assert.equal(updates.length, 0);
});

for (const complete of [false, true]) {
  test(`mixed leads release only job-backed leads when ${complete ? 'complete' : 'pending'}`, async (t) => {
    const { updates } = setup(t, { jobs: ['managed'], complete });
    const res = response();
    await releaseFullenrichResults(request(['managed', 'legacy']), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.complete, complete);
    assert.deepEqual(updates[0].release_lead_ids, ['managed']);
    assert.deepEqual(res.body.data.pendingLeadIds, complete ? [] : ['managed']);
    assert.deepEqual(res.body.data.revealedLeadIds, complete ? ['managed'] : []);
    assert.deepEqual(res.body.data.leads, complete ? [{ id: 'managed', email: 'found@example.org' }] : []);
  });
}

test('new jobless leads are not skipped while generation is still starting jobs', async (t) => {
  const { updates } = setup(t, { jobs: ['managed'], status: 'ongoing' });
  const res = response();
  await releaseFullenrichResults(request(['managed', 'legacy']), res);
  assert.equal(res.statusCode, 409);
  assert.equal(updates.length, 0);
});

test('release still rejects anything other than the complete owned lead list', async (t) => {
  const { updates } = setup(t, { jobs: ['managed'] });
  const res = response();
  await releaseFullenrichResults(request(['managed', 'not-owned']), res);
  assert.equal(res.statusCode, 400);
  assert.equal(updates.length, 0);
});

test('jobs from another organization are not mistaken for jobless leads', async (t) => {
  const { updates } = setup(t, { jobs: ['managed'], foreignJobs: ['legacy'] });
  const res = response();
  await releaseFullenrichResults(request(['managed', 'legacy']), res);
  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /another organization/);
  assert.equal(updates.length, 0);
});
