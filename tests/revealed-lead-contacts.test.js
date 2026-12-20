'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const Users = require('../dist/models/Users').default;
const { CustomerPref } = require('../dist/models/CustomerPref');
const { Leads } = require('../dist/models/Leads');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const Reveal = require('../dist/models/UserLeadReveal').default;
const fullenrichModule = require('../dist/utils/fullenrichModule');
const { serializeLeadContactsForUser } = require('../dist/utils/revealedLeadContacts');
const { userLeads } = require('../dist/controllers/usersControllers/userLeads');
const { leadsPrompt } = require('../dist/controllers/aiControllers/leadPrompt');
const { aiService } = require('../dist/utils/http/services/aiService');

const lead = (id) => ({
  id,
  toJSON: () => ({ id, email: `${id}@example.org`, phone: '123' }),
});

test('Apollo leads retain contacts without reveal grants', async (t) => {
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => false);
  t.mock.method(Job, 'findAll', async ({ where }) => {
    assert.equal(where.user_id, 'user-1');
    assert.deepEqual(where.lead_ids[Op.overlap], ['apollo']);
    return [];
  });
  t.mock.method(Reveal, 'findAll', async () => {
    throw new Error('No reveal lookup is needed for unprotected leads');
  });
  assert.deepEqual(await serializeLeadContactsForUser('user-1', [lead('apollo')]), [
    { id: 'apollo', email: 'apollo@example.org', phone: '123' },
  ]);
});

test('Fullenrich users see contacts only for revealed leads', async (t) => {
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => true);
  t.mock.method(Job, 'findAll', async () => {
    throw new Error('Enabled organizations protect all current leads');
  });
  t.mock.method(Reveal, 'findAll', async ({ where }) => {
    assert.equal(where.user_id, 'user-1');
    assert.deepEqual(where.lead_id[Op.in], ['hidden', 'revealed']);
    return [{ lead_id: 'revealed' }];
  });
  assert.deepEqual(await serializeLeadContactsForUser('user-1', [
    lead('hidden'), lead('revealed'),
  ]), [
    { id: 'hidden', email: null, phone: null },
    { id: 'revealed', email: 'revealed@example.org', phone: '123' },
  ]);
});

test('old Fullenrich jobs remain protected after switching providers', async (t) => {
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => false);
  t.mock.method(Job, 'findAll', async () => [
    { lead_ids: ['fullenrich-hidden', 'fullenrich-revealed'] },
  ]);
  t.mock.method(Reveal, 'findAll', async ({ where }) => {
    assert.deepEqual(where.lead_id[Op.in], ['fullenrich-hidden', 'fullenrich-revealed']);
    return [{ lead_id: 'fullenrich-revealed' }];
  });
  assert.deepEqual(await serializeLeadContactsForUser('user-1', [
    lead('apollo'), lead('fullenrich-hidden'), lead('fullenrich-revealed'),
  ]), [
    { id: 'apollo', email: 'apollo@example.org', phone: '123' },
    { id: 'fullenrich-hidden', email: null, phone: null },
    { id: 'fullenrich-revealed', email: 'fullenrich-revealed@example.org', phone: '123' },
  ]);
});

test('provider lookup failures do not expose contacts', async (t) => {
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => false);
  t.mock.method(Job, 'findAll', async () => { throw new Error('database unavailable'); });
  await assert.rejects(serializeLeadContactsForUser('user-1', [lead('hidden')]), /database unavailable/);
});

test('lead list and prompt responses enforce the same provider-aware policy', async (t) => {
  let enabled = false;
  t.mock.method(fullenrichModule, 'isFullenrichEnabledForUser', async () => enabled);
  t.mock.method(Job, 'findAll', async () => []);
  t.mock.method(Reveal, 'findAll', async () => []);
  t.mock.method(Users, 'findOne', async () => ({}));
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: 'completed' }));
  t.mock.method(Leads, 'findAll', async () => [lead('lead-1')]);
  t.mock.method(aiService, 'request', async () => ({ data: ['lead-1'] }));

  const response = () => ({
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  });
  const request = { user: { id: 'user-1' }, query: {}, body: { keyword: 'sales' } };
  for (enabled of [false, true]) {
    const listResponse = response();
    const promptResponse = response();
    await userLeads(request, listResponse);
    await leadsPrompt(request, promptResponse);
    assert.equal(listResponse.statusCode, 200);
    assert.equal(promptResponse.statusCode, 200);
    const expectedEmail = enabled ? null : 'lead-1@example.org';
    const expectedPhone = enabled ? null : '123';
    for (const result of [listResponse.body.data.leads[0], promptResponse.body.data[0]]) {
      assert.equal(result.email, expectedEmail);
      assert.equal(result.phone, expectedPhone);
    }
  }
});
