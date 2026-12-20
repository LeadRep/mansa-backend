'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { database } = require('../dist/configs/database/database');
const { Leads } = require('../dist/models/Leads');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const Reveal = require('../dist/models/UserLeadReveal').default;
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const { ingestFullenrichResult, refreshPendingFullenrichJob } = require('../dist/utils/fullenrichIngestion');
const { completeFullenrichReleaseRequest } = require('../dist/utils/fullenrichRelease');

const transaction = { LOCK: { UPDATE: 'UPDATE' } };
const record = (id, email) => ({
  custom: { lead_id: id },
  contact_info: email ? { most_probable_work_email: { email } } : {},
});

function setup(t, job) {
  const contacts = new Map([['lead-1', {}], ['lead-2', {}]]);
  const releases = [];
  let insideTransaction = false;
  t.mock.method(database, 'transaction', async (callback) => {
    insideTransaction = true;
    try {
      return await callback(transaction);
    } finally {
      insideTransaction = false;
    }
  });
  t.mock.method(Job, 'findByPk', async () => job);
  t.mock.method(Job, 'findAll', async () => [job]);
  t.mock.method(Reveal, 'bulkCreate', async (values) => {
    assert.equal(insideTransaction, false);
    releases.push(...values);
  });
  t.mock.method(Leads, 'findOne', async ({ where, transaction: tx }) => {
    assert.equal(tx, transaction);
    const contact = contacts.get(where.id);
    if (!contact) return null;
    return {
      update: async (values, options) => {
        assert.equal(options.transaction, transaction);
        Object.assign(contact, values);
      },
    };
  });
  job.update = async (values, options) => {
    assert.equal(options.transaction, transaction);
    Object.assign(job, values);
  };
  return { contacts, releases };
}

function makeJob() {
  return {
    id: 'job-1',
    user_id: 'user-1',
    organization_id: 'org-1',
    enrichment_id: 'provider-1',
    lead_ids: ['lead-1', 'lead-2'],
    release_lead_ids: ['lead-1', 'lead-2'],
    release_request_id: 'release-1',
    status: 'IN_PROGRESS',
    processed_lead_ids: [],
    results_ingested_at: null,
    createdAt: new Date(Date.now() - 6 * 60 * 1000),
  };
}

test('release waits for complete terminal results, then reveals all leads', async (t) => {
  const job = makeJob();
  const { contacts, releases } = setup(t, job);

  await ingestFullenrichResult(job.id, {
    status: 'FINISHED',
    data: [record('lead-1', 'first@example.org')],
  });
  assert.equal(job.results_ingested_at, null);
  assert.equal(releases.length, 0);

  await ingestFullenrichResult(job.id, {
    status: 'FINISHED',
    data: [record('lead-1', 'first@example.org'), record('lead-2')],
  });
  assert.ok(job.results_ingested_at instanceof Date);
  assert.equal(contacts.get('lead-1').email, 'first@example.org');
  assert.equal(contacts.get('lead-2').email, undefined);
  assert.deepEqual(releases.map((item) => item.lead_id), ['lead-1', 'lead-2']);

  await ingestFullenrichResult(job.id, {
    status: 'IN_PROGRESS',
    data: [record('lead-1', 'stale@example.org')],
  });
  assert.equal(job.status, 'FINISHED');
  assert.equal(contacts.get('lead-1').email, 'first@example.org');
});

test('failed jobs can release, but successful jobs require ingestion', async (t) => {
  const job = makeJob();
  const { releases } = setup(t, job);
  job.status = 'FINISHED';
  assert.equal((await completeFullenrichReleaseRequest('release-1', 'user-1', 'org-1')).complete, false);
  job.status = 'FAILED';
  assert.equal((await completeFullenrichReleaseRequest('release-1', 'user-1', 'org-1')).complete, true);
  assert.equal(releases.length, 2);
});

test('one uningested job blocks release of the entire group', async (t) => {
  const first = makeJob();
  first.status = 'FINISHED';
  first.results_ingested_at = new Date();
  first.release_lead_ids = ['lead-1'];
  const second = makeJob();
  second.status = 'FINISHED';
  second.release_lead_ids = ['lead-2'];
  const { releases } = setup(t, first);
  Job.findAll.mock.mockImplementation(async () => [first, second]);

  assert.equal((await completeFullenrichReleaseRequest('release-1', 'user-1', 'org-1')).complete, false);
  assert.equal(releases.length, 0);
  second.results_ingested_at = new Date();
  assert.equal((await completeFullenrichReleaseRequest('release-1', 'user-1', 'org-1')).complete, true);
  assert.deepEqual(releases.map((item) => item.lead_id), ['lead-1', 'lead-2']);
});

test('a contact update failure prevents the terminal status and release', async (t) => {
  const job = makeJob();
  const { releases } = setup(t, job);
  Leads.findOne.mock.mockImplementation(async () => ({
    update: async () => { throw new Error('database write failed'); },
  }));
  await assert.rejects(ingestFullenrichResult(job.id, {
    status: 'FINISHED',
    data: [record('lead-1', 'first@example.org'), record('lead-2')],
  }), /database write failed/);
  assert.equal(job.status, 'IN_PROGRESS');
  assert.equal(job.results_ingested_at, null);
  assert.equal(releases.length, 0);
});

test('pending release recovers missed webhook through the provider', async (t) => {
  const job = makeJob();
  const { contacts, releases } = setup(t, job);
  let polls = 0;
  t.mock.method(Job, 'update', async () => [1]);
  t.mock.method(fullenrichService, 'getBulkEnrichment', async () => {
    polls++;
    return { data: { status: 'FINISHED', data: [
      record('lead-1', 'first@example.org'),
      record('lead-2', 'second@example.org'),
    ] } };
  });
  await refreshPendingFullenrichJob(job);
  assert.equal(polls, 1);
  assert.equal(contacts.get('lead-2').email, 'second@example.org');
  assert.equal(releases.length, 2);
  await refreshPendingFullenrichJob(job);
  assert.equal(polls, 1);
});

test('a provider response that is still in progress leaves release pending', async (t) => {
  const job = makeJob();
  const { releases } = setup(t, job);
  t.mock.method(Job, 'update', async () => [1]);
  t.mock.method(fullenrichService, 'getBulkEnrichment', async () => {
    throw {
      status: 400,
      originalError: { response: { data: { code: 'error.enrichment.in_progress' } } },
    };
  });
  await refreshPendingFullenrichJob(job);
  assert.equal(job.results_ingested_at, null);
  assert.equal(releases.length, 0);
});

test('polling waits for the grace period and respects an existing claim', async (t) => {
  const job = makeJob();
  setup(t, job);
  let claims = 0;
  let polls = 0;
  t.mock.method(Job, 'update', async () => {
    claims++;
    return [0];
  });
  t.mock.method(fullenrichService, 'getBulkEnrichment', async () => {
    polls++;
  });
  job.createdAt = new Date();
  assert.equal(await refreshPendingFullenrichJob(job), false);
  assert.equal(claims, 0);
  job.createdAt = new Date(Date.now() - 6 * 60 * 1000);
  assert.equal(await refreshPendingFullenrichJob(job), false);
  assert.equal(claims, 1);
  assert.equal(polls, 0);
});

test('unexpected provider errors remain visible to the caller', async (t) => {
  const job = makeJob();
  setup(t, job);
  t.mock.method(Job, 'update', async () => [1]);
  t.mock.method(fullenrichService, 'getBulkEnrichment', async () => {
    throw new Error('provider unavailable');
  });
  await assert.rejects(refreshPendingFullenrichJob(job), /provider unavailable/);
});
