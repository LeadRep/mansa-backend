'use strict';

process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { database } = require('../dist/configs/database/database');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const { adminAuth } = require('../dist/middlewares/adminAuth');
const adminRoutes = require('../dist/routes/adminRoutes').default;
const { listEnrichmentJobs } = require('../dist/controllers/adminControllers/enrichmentJobs');

test('admins see delays from the request, without any contact data', async (t) => {
  const start = new Date(Date.now() - 10 * 60 * 1000);
  const after = (seconds) => new Date(start.getTime() + seconds * 1000);
  const base = {
    user_id: 'u1', organization_id: 'o1', lead_ids: ['a', 'b'], processed_lead_ids: ['a'], cost_credits: null,
    error_message: null, createdAt: start, enrichment_id: 'provider-1', webhook_count: 0, first_webhook_at: null, last_webhook_at: null,
    request_payload: { data: [{ first_name: 'Secret', enrich_fields: ['contact.work_emails', 'contact.phones'] }] },
  };
  const find = t.mock.method(Job, 'findAndCountAll', async () => ({ count: 26, rows: [
    { ...base, id: 'done', status: 'FINISHED', first_webhook_at: after(41.26), last_webhook_at: after(95), webhook_count: 3, webhook_payload_hash: 'h', results_ingested_at: after(95) },
    { ...base, id: 'fetched', status: 'FINISHED', last_result_poll_at: after(324), results_ingested_at: after(325) },
    { ...base, id: 'late', status: 'FINISHED', last_result_poll_at: after(324), results_ingested_at: after(325), webhook_payload_hash: 'h', first_webhook_at: after(400), last_webhook_at: after(410), webhook_count: 2 },
    { ...base, id: 'silent', status: 'CREATED', enrichment_id: 'starting-x' },
  ] }));
  t.mock.method(database, 'query', async () => [{
    jobs: 2, failed: 0, credits: 5, measured: 1, first_median: 41.26, last_median: 95, last_max: '95.0',
  }]);
  t.mock.method(Users, 'findAll', async () => [{ id: 'u1', firstName: 'Ada', lastName: '', email: 'x' }]);
  t.mock.method(Organizations, 'findAll', async () => []);
  const response = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await listEnrichmentJobs({ query: { status: 'toString' } }, response);
  assert.equal(response.code, 200);
  const { jobs, summary, totalPages } = response.body.data;
  assert.deepEqual([jobs[0].first_webhook_seconds, jobs[0].last_webhook_seconds, jobs[0].webhook_late], [41.3, 95, false]);
  assert.deepEqual([jobs[0].fields, jobs[0].leads, jobs[0].leads_done, jobs[0].user_name], [['email', 'phone'], 2, 1, 'Ada']);
  assert.deepEqual(jobs.map((job) => job.backup_seconds), [null, 325, 325, null]);
  assert.deepEqual([jobs[3].state, jobs[3].webhook_late, jobs[3].enrichment_id, jobs[3].first_webhook_seconds], ['running', true, null, null]);
  assert.deepEqual([summary.first_median_seconds, summary.last_max_seconds, totalPages], [41, 95, 2]);
  assert.ok(!JSON.stringify(response.body).includes('Secret'));
  // Prepared jobs that were never sent are left out.
  assert.deepEqual(find.mock.calls[0].arguments[0].where.status[Op.notIn], ['NOT_STARTED', 'SUPERSEDED']);
});

test('the job list is behind the admin check', () => {
  const layers = adminRoutes.stack;
  const guard = layers.findIndex((layer) => layer.handle === adminAuth);
  const route = layers.findIndex((layer) => layer.route?.path === '/enrichment/jobs');
  assert.ok(guard >= 0 && route > guard);
});
