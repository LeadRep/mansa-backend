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
const fullenrichModule = require('../dist/utils/fullenrichModule');
const { getFullenrichJob, getFullenrichJobsForLeads } = require('../dist/controllers/fullenrich/fullenrichController');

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

test('a job completes only with every result, but known leads are shown before', async (t) => {
  const job = makeJob();
  const { contacts, releases } = setup(t, job);

  await ingestFullenrichResult(job.id, {
    status: 'FINISHED',
    data: [record('lead-1', 'first@example.org')],
  });
  assert.equal(job.results_ingested_at, null);
  assert.deepEqual(releases.splice(0).map((item) => item.lead_id), ['lead-1']);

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

test('work-email-only jobs do not save unrequested or generic contact data', async (t) => {
  const job = makeJob();
  job.lead_ids = ['lead-1'];
  job.request_payload = { data: [{
    custom: { lead_id: 'lead-1' },
    enrich_fields: ['contact.work_emails'],
  }] };
  const { contacts } = setup(t, job);
  await ingestFullenrichResult(job.id, {
    status: 'FINISHED',
    data: [{
      custom: { lead_id: 'lead-1' },
      contact_info: {
        most_probable_email: { email: 'personal@example.org' },
        most_probable_phone: { number: '+123', line_type: 'MOBILE' },
      },
    }],
  });
  assert.equal(contacts.get('lead-1').email, undefined);
  assert.equal(contacts.get('lead-1').phone, undefined);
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

test('one uningested job keeps the group open without hiding the others', async (t) => {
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
  assert.deepEqual(releases.splice(0).map((item) => item.lead_id), ['lead-1']);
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

test('both job endpoints wait for ingestion before reporting missing fields as not found', async (t) => {
  const job = {
    ...makeJob(),
    status: 'FINISHED',
    release_request_id: null,
    release_lead_ids: [],
    request_payload: {
      data: [
        { custom: { lead_id: 'lead-1' }, enrich_fields: ['contact.work_emails', 'contact.phones'] },
        { custom: { lead_id: 'lead-2' }, enrich_fields: ['contact.work_emails'] },
      ],
    },
  };
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(fullenrichModule, 'getUserFullenrichOrganization', async () => ({ organization_id: 'org-1' }));
  t.mock.method(Job, 'findOne', async () => job);
  t.mock.method(Job, 'findAll', async ({ attributes }) => {
    assert.ok(attributes.includes('results_ingested_at'));
    return [job];
  });
  t.mock.method(Leads, 'findAll', async () => [
    { id: 'lead-1', email: 'first@example.org', phone: null },
    { id: 'lead-2', email: null, phone: null },
  ]);
  t.mock.method(Reveal, 'findAll', async () => []);
  const request = {
    user: { id: 'user-1' },
    params: { jobId: job.id },
    query: { leadIds: job.lead_ids.join(',') },
  };
  const response = () => ({
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });

  for (const [status, ingestedAt, missingState] of [
    ['FINISHED', null, 'Searching'],
    ['FINISHED', new Date(), 'Not found'],
    ['FAILED', null, 'Failed'],
    ['IN_PROGRESS', null, 'Searching'],
  ]) {
    job.status = status;
    job.results_ingested_at = ingestedAt;
    const single = response();
    const list = response();
    await getFullenrichJob(request, single);
    await getFullenrichJobsForLeads(request, list);
    assert.equal(single.statusCode, 200);
    assert.equal(list.statusCode, 200);
    for (const result of [single.body.data, list.body.data[0]]) {
      assert.deepEqual(result.requested_fields, [
        { lead_id: 'lead-1', fields: { email: 'Found', phone: missingState } },
        { lead_id: 'lead-2', fields: { email: missingState, phone: 'Not searched' } },
      ]);
    }
  }
});

test('each contact is shown when it is ready, and the final result keeps the total cost', async (t) => {
  const job = makeJob();
  const { contacts, releases } = setup(t, job);
  await ingestFullenrichResult(job.id, { status: 'IN_PROGRESS', cost: { credits: 1 }, data: [record('lead-2', 'second@example.org')] }, 'hash');
  assert.equal(contacts.get('lead-2').email, 'second@example.org');
  assert.deepEqual(releases.splice(0).map((item) => item.lead_id), ['lead-2']);
  assert.deepEqual([job.status, job.processed_lead_ids, job.cost_credits, job.result_payload, job.webhook_payload_hash],
    ['IN_PROGRESS', ['lead-2'], undefined, undefined, undefined]);
  const first = job.first_webhook_at;
  assert.ok(first instanceof Date);
  await ingestFullenrichResult(job.id, { status: 'FINISHED', cost: { credits: 2 }, data: [record('lead-1', 'a@example.org'), record('lead-2', 'second@example.org')] });
  assert.equal(job.cost_credits, 2);
  // Fetched by us, so it is not counted as a notification.
  assert.deepEqual([job.first_webhook_at, job.webhook_count], [first, 1]);
  assert.ok(job.results_ingested_at);
});

test('a job that ran out of credits does not report unsearched contacts as not found', async (t) => {
  const job = makeJob();
  setup(t, job);
  await ingestFullenrichResult(job.id, { status: 'CREDITS_INSUFFICIENT', data: [record('lead-1', 'a@example.org'), record('lead-2')] });
  assert.deepEqual(job.processed_lead_ids, ['lead-1']);
});

test('webhooks that arrive after our own check are timed until the final one', async (t) => {
  const job = { ...makeJob(), status: 'FINISHED', results_ingested_at: new Date(), webhook_payload_hash: null };
  const { contacts } = setup(t, job);
  await ingestFullenrichResult(job.id, { status: 'IN_PROGRESS', data: [record('lead-1', 'late@example.org')] }, 'h1');
  await ingestFullenrichResult(job.id, { status: 'FINISHED', data: [] }, 'h2');
  assert.deepEqual([job.webhook_count, job.webhook_payload_hash, contacts.get('lead-1').email], [2, 'h2', undefined]);
  const last = job.last_webhook_at;
  await ingestFullenrichResult(job.id, { status: 'FINISHED', data: [] }, 'h3');
  assert.deepEqual([job.webhook_count, job.last_webhook_at, job.webhook_payload_hash], [2, last, 'h2']);
});
