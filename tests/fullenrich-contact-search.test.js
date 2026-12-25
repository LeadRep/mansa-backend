'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Job = require('../dist/models/ContactSearchEnrichmentJob').default;
const moduleGate = require('../dist/utils/fullenrichModule');
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const {
  startUserSearchContactEnrichment,
  getUserSearchContactEnrichment,
  startAdminSearchContactEnrichment,
  getAdminSearchContactEnrichment,
} = require('../dist/controllers/fullenrich/searchContactEnrichment');

const response = () => ({
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const requestId = 'c2021873-02cb-4e1f-bd78-64e8167d8c99';
const contacts = [{ id: 'one', first_name: 'First', last_name: 'Last', domain: 'example.org' }];
const request = (body = {}) => ({ user: { id: 'user-1' }, body, params: { jobId: 'job-1' } });

test('a repeated request is owner-scoped and does not send a second paid request', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findOrCreate', async ({ where }) => {
    assert.deepEqual(where, { user_id: 'user-1', request_id: requestId });
    return [{ id: 'job-1', scope: 'user', inputs: contacts, status: 'CREATED', results: null, error_message: null }, false];
  });
  const start = t.mock.method(fullenrichService, 'startBulkEnrichment', async () => {
    throw new Error('must not start');
  });
  const res = response();
  await startUserSearchContactEnrichment(request({ requestId, contacts }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(start.mock.calls.length, 0);
  const conflict = response();
  await startUserSearchContactEnrichment(request({ requestId, contacts: [{ ...contacts[0], domain: 'other.org' }] }), conflict);
  assert.equal(conflict.statusCode, 409);
});

test('ambiguous start failures are recorded without retrying the provider', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  const job = {
    id: 'job-1', inputs: contacts, status: 'STARTING', results: null,
    async update(changes) { Object.assign(this, changes); },
  };
  t.mock.method(Job, 'findOrCreate', async () => [job, true]);
  const start = t.mock.method(fullenrichService, 'startBulkEnrichment', async (_payload, retries) => {
    assert.equal(retries, 0);
    throw new Error('connection lost');
  });
  const res = response();
  await startUserSearchContactEnrichment(request({ requestId, contacts }), res);
  assert.equal(res.body.data.status, 'UNKNOWN');
  assert.match(res.body.data.error, /contact support with reference/i);
  assert.doesNotMatch(JSON.stringify(res.body), /fullenrich/i);
  assert.equal(start.mock.calls.length, 1);
});

test('user enrichment requests work email only while admin can request mobile', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findOrCreate', async () => [{
    id: 'job-1', inputs: contacts, status: 'STARTING', results: null,
    async update(changes) { Object.assign(this, changes); },
  }, true]);
  const start = t.mock.method(fullenrichService, 'startBulkEnrichment', async () => ({ data: { enrichment_id: 'provider-1' } }));
  await startUserSearchContactEnrichment(request({ requestId, contacts }), response());
  await startAdminSearchContactEnrichment(request({ requestId, contacts }), response());
  assert.deepEqual(start.mock.calls[0].arguments[0].data[0].enrich_fields, ['contact.work_emails']);
  assert.deepEqual(start.mock.calls[1].arguments[0].data[0].enrich_fields, ['contact.work_emails', 'contact.phones']);
});

test('status requests enforce ownership', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findOne', async ({ where }) => {
    assert.deepEqual(where, { id: 'job-1', user_id: 'user-1', scope: 'user' });
    return null;
  });
  const get = t.mock.method(fullenrichService, 'getBulkEnrichment', async () => { throw new Error('must not poll'); });
  const res = response();
  await getUserSearchContactEnrichment(request(), res);
  assert.equal(res.statusCode, 404);
  assert.equal(get.mock.calls.length, 0);
});

test('concurrent or recent status checks do not poll the provider', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findOne', async () => ({ id: 'job-1', provider_id: 'provider-1', status: 'CREATED' }));
  t.mock.method(Job, 'update', async () => [0]);
  const get = t.mock.method(fullenrichService, 'getBulkEnrichment', async () => { throw new Error('must not poll'); });
  const res = response();
  await getUserSearchContactEnrichment(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(get.mock.calls.length, 0);
});

test('partial results remain pending and complete results expose only mobile phones', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  const job = {
    id: 'job-1', provider_id: 'provider-1', status: 'CREATED', inputs: contacts, results: null, error_message: null,
    async update(changes) { Object.assign(this, changes); },
  };
  t.mock.method(Job, 'findOne', async () => job);
  t.mock.method(Job, 'update', async () => [1]);
  const get = t.mock.method(fullenrichService, 'getBulkEnrichment', async () => ({ data: { status: 'FINISHED', data: [] } }));
  const partial = response();
  await getUserSearchContactEnrichment(request(), partial);
  assert.equal(partial.body.data.status, 'CREATED');
  assert.equal(job.results, null);
  get.mock.mockImplementation(async () => ({ data: {
    status: 'FINISHED',
    data: [{
      custom: { contact_id: 'one' },
      contact_info: {
        most_probable_work_email: { email: 'person@example.org' },
        most_probable_phone: { number: '+123', line_type: 'LANDLINE' },
      },
    }],
  } }));
  const finished = response();
  await getUserSearchContactEnrichment(request(), finished);
  assert.deepEqual(finished.body.data.results, [{ id: 'one', email: 'person@example.org', phone: null }]);
  job.status = 'CREATED';
  get.mock.mockImplementation(async () => ({ data: {
    status: 'FINISHED',
    data: [{ custom: { contact_id: 'one' }, contact_info: {
      most_probable_email: { email: 'personal@example.org' },
      most_probable_phone: { number: '+999', line_type: 'LANDLINE' },
      phones: [{ number: '+123', line_type: 'MOBILE' }],
    } }],
  } }));
  const mobile = response();
  await getUserSearchContactEnrichment(request(), mobile);
  assert.equal(mobile.body.data.results[0].phone, null);
  assert.equal(mobile.body.data.results[0].email, null);
  job.status = 'CREATED';
  const admin = response();
  await getAdminSearchContactEnrichment(request(), admin);
  assert.equal(admin.body.data.results[0].phone, '+123');
});

test('in-progress provider responses remain pending without failing', async (t) => {
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findOne', async () => ({ id: 'job-1', provider_id: 'provider-1', status: 'CREATED' }));
  t.mock.method(Job, 'update', async () => [1]);
  t.mock.method(fullenrichService, 'getBulkEnrichment', async () => {
    throw { status: 400, originalError: { response: { data: { code: 'error.enrichment.in_progress' } } } };
  });
  const res = response();
  await getUserSearchContactEnrichment(request(), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.status, 'CREATED');
});
