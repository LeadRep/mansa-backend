'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const SharedLeads = require('../dist/models/SharedLeads').default;
const { ArchivedSharedLeads } = require('../dist/models/Leads');
const Job = require('../dist/models/FullenrichEnrichmentJob').default;
const Reveal = require('../dist/models/UserLeadReveal').default;
const { viewSharedLeads } = require('../dist/controllers/sharedControllers/viewSharedLeads');

test('shared links hide the owner, internal data and unrevealed contacts', async (t) => {
  const ids = ['hidden', 'revealed', 'legacy'];
  t.mock.method(SharedLeads, 'findOne', async () => ({
    userId: 'owner-secret', leadIds: ids, expiresAt: new Date(Date.now() + 60000),
  }));
  t.mock.method(SharedLeads, 'increment', async () => {});
  t.mock.method(SharedLeads, 'update', async () => {});
  t.mock.method(ArchivedSharedLeads, 'findAll', async () => ids.map((id) => ({
    toJSON: () => ({
      id, owner_id: 'owner-secret', full_name: id, email: `${id}@example.org`, phone: '123',
      intro_mail: { body: 'private draft' },
      organization: { name: 'Example', raw_note: 'internal' },
    }),
  })));
  t.mock.method(Job, 'findAll', async ({ where }) => {
    assert.equal(where.user_id, 'owner-secret');
    return [{ lead_ids: ['hidden', 'revealed'] }];
  });
  t.mock.method(Reveal, 'findAll', async () => [{ lead_id: 'revealed' }]);

  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await viewSharedLeads({ params: { token: 'a'.repeat(64) } }, res);

  assert.equal(res.statusCode, 200);
  const body = JSON.stringify(res.body);
  for (const secret of ['owner-secret', 'private draft', 'internal', 'hidden@example.org']) {
    assert.ok(!body.includes(secret), `leaked ${secret}`);
  }
  assert.deepEqual(res.body.data.leads.map((l) => [l.email, l.phone]), [
    [null, null], ['revealed@example.org', '123'], ['legacy@example.org', '123'],
  ]);
  assert.deepEqual(res.body.data.leads[0].organization, { name: 'Example' });
});
