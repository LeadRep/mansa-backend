'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { database } = require('../dist/configs/database/database');
const { Leads } = require('../dist/models/Leads');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const Reveal = require('../dist/models/UserLeadReveal').default;
const trace = require('../dist/utils/fullEnrichTrace');
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const { prepareEnrichmentForLeads } = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const { fullenrichWebhook } = require('../dist/controllers/fullenrich/fullenrichController');
const { confirmFullenrichJobStart, startPendingFullenrichJob } = require('../dist/utils/fullenrichIngestion');

const transaction = { LOCK: { UPDATE: 'UPDATE' } };
const key = 'test-fullenrich-webhook-key';

function response() {
  return {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
  };
}

function request(payload, signature = true) {
  const body = Buffer.from(JSON.stringify(payload));
  const digest = crypto.createHmac('sha1', key).update(body).digest('hex');
  return { body, header: () => signature ? digest : undefined };
}

function useTestEnv(t) {
  const originalKey = process.env.FULLENRICH_API_KEY;
  const originalWebhook = process.env.FULLENRICH_WEBHOOK_URL;
  process.env.FULLENRICH_API_KEY = key;
  process.env.FULLENRICH_WEBHOOK_URL = 'https://example.org/webhook';
  t.after(() => {
    if (originalKey === undefined) delete process.env.FULLENRICH_API_KEY;
    else process.env.FULLENRICH_API_KEY = originalKey;
    if (originalWebhook === undefined) delete process.env.FULLENRICH_WEBHOOK_URL;
    else process.env.FULLENRICH_WEBHOOK_URL = originalWebhook;
  });
}

function setup(t) {
  useTestEnv(t);
  let job;
  const contact = {};
  const releases = [];
  t.mock.method(trace, 'traceFullenrichCall', () => {});
  t.mock.method(database, 'transaction', async (callback) => callback(transaction));
  t.mock.method(Job, 'create', async (values) => {
    job = {
      ...values,
      processed_lead_ids: [],
      results_ingested_at: null,
      cost_credits: null,
      release_request_id: null,
      release_lead_ids: [],
      async update(changes, options) {
        assert.equal(options.transaction, transaction);
        Object.assign(this, changes);
      },
    };
    return job;
  });
  t.mock.method(Job, 'findOne', async ({ where }) =>
    job?.enrichment_id === where.enrichment_id ? job : null);
  t.mock.method(Job, 'findByPk', async (id) => job?.id === id ? job : null);
  t.mock.method(Job, 'findAll', async () => job ? [job] : []);
  t.mock.method(Job, 'update', async (changes, { where }) => {
    if (!job || job.id !== where.id || job.status !== where.status) return [0];
    Object.assign(job, changes);
    return [1];
  });
  t.mock.method(Leads, 'findOne', async () => ({
    update: async (changes) => Object.assign(contact, changes),
  }));
  t.mock.method(Reveal, 'bulkCreate', async (values) => { releases.push(...values); });
  return { getJob: () => job, contact, releases };
}

for (const responseLost of [false, true]) {
  test(`early signed callback is saved before ${responseLost ? 'a failed' : 'the successful'} start response`, async (t) => {
    const { getJob, contact, releases } = setup(t);
    t.mock.method(fullenrichService, 'startBulkEnrichment', async (payload) => {
      const job = getJob();
      assert.equal(payload.data[0].custom.job_id, job.id);
      assert.match(job.enrichment_id, /^starting-/);
      job.release_request_id = 'release-1';
      job.release_lead_ids = ['lead-1'];
      const callback = {
        id: 'provider-1',
        status: 'FINISHED',
        cost: { credits: 1 },
        data: [{
          custom: payload.data[0].custom,
          contact_info: { most_probable_work_email: { email: 'found@example.org' } },
        }],
      };
      const res = response();
      await fullenrichWebhook(request(callback), res);
      assert.equal(res.statusCode, 200);
      assert.equal(job.enrichment_id, 'provider-1');
      assert.equal(job.status, 'FINISHED');
      assert.equal(contact.email, 'found@example.org');
      assert.equal(releases.length, 1);
      if (responseLost) throw new Error('start response lost');
      return { data: { enrichment_id: 'provider-1', status: 'CREATED', cost: { credits: 0 } } };
    });

    await prepareEnrichmentForLeads('user-1', 'org-1', [
      { id: 'lead-1', first_name: 'First', last_name: 'Last', organization: { domain: 'example.org' } },
    ], transaction);
    getJob().status = 'PENDING_START';
    getJob().release_request_id = 'release-1';
    await startPendingFullenrichJob(getJob());
    const job = getJob();
    assert.equal(job.enrichment_id, 'provider-1');
    assert.equal(job.status, 'FINISHED');
    assert.equal(job.cost_credits, 1);
    assert.ok(job.results_ingested_at);
  });
}

test('unsigned callbacks cannot bind a job', async (t) => {
  setup(t);
  let lookups = 0;
  Job.findByPk.mock.mockImplementation(async () => { lookups++; return null; });
  const res = response();
  await fullenrichWebhook(request({
    id: 'provider-1',
    status: 'FINISHED',
    data: [{ custom: { job_id: crypto.randomUUID(), lead_id: 'lead-1' } }],
  }, false), res);
  assert.equal(res.statusCode, 401);
  assert.equal(lookups, 0);
});

test('a signed terminal callback without records correlates through the job name', async (t) => {
  const { getJob, releases } = setup(t);
  t.mock.method(fullenrichService, 'startBulkEnrichment', async (payload) => {
    const job = getJob();
    job.release_request_id = 'release-1';
    job.release_lead_ids = ['lead-1'];
    const res = response();
    await fullenrichWebhook(request({
      id: 'provider-1',
      name: payload.name,
      status: 'CANCELED',
      data: [],
    }), res);
    assert.equal(res.statusCode, 200);
    return { data: { enrichment_id: 'provider-1', status: 'CREATED' } };
  });
  await prepareEnrichmentForLeads('user-1', 'org-1', [
    { id: 'lead-1', linkedin_url: 'https://www.linkedin.com/in/example' },
  ], transaction);
  getJob().status = 'PENDING_START';
  getJob().release_request_id = 'release-1';
  await startPendingFullenrichJob(getJob());
  assert.equal(getJob().enrichment_id, 'provider-1');
  assert.equal(getJob().status, 'CANCELED');
  assert.equal(releases.length, 1);
});

test('an uncorrelatable callback is retried and processed once the provider ID is saved', async (t) => {
  const { getJob } = setup(t);
  await Job.create({
    id: crypto.randomUUID(),
    enrichment_id: 'starting-pending',
    user_id: 'user-1',
    organization_id: 'org-1',
    lead_ids: ['lead-1'],
    status: 'STARTING',
  });
  const callback = { id: 'provider-1', status: 'CANCELED', data: [] };
  const first = response();
  await fullenrichWebhook(request(callback), first);
  assert.equal(first.statusCode, 503);
  await confirmFullenrichJobStart(getJob().id, 'provider-1', 'CREATED', null);
  const retry = response();
  await fullenrichWebhook(request(callback), retry);
  assert.equal(retry.statusCode, 200);
  assert.equal(getJob().status, 'CANCELED');
});

test('a provider ID already bound by a callback cannot be replaced', async (t) => {
  setup(t);
  const job = await Job.create({
    id: crypto.randomUUID(),
    enrichment_id: 'provider-1',
    user_id: 'user-1',
    organization_id: 'org-1',
    lead_ids: ['lead-1'],
    status: 'IN_PROGRESS',
  });
  await assert.rejects(
    confirmFullenrichJobStart(job.id, 'provider-2', 'CREATED', null),
    /does not match/
  );
  assert.equal(job.enrichment_id, 'provider-1');
  assert.equal(job.status, 'IN_PROGRESS');
});
