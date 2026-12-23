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
  t.mock.method(Job, 'create', async () => { throw new Error('release must not create jobs'); });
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
  return { updates };
}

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
