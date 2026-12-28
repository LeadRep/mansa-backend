'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const migration = require('../migrations/20261223090000_enable_fullenrich_by_default');
const { FEATURES } = require('../dist/utils/organizationFeatures');
const { CustomerPref } = require('../dist/models/CustomerPref');
const fullenrich = require('../dist/controllers/fullenrich/fullenrichLeadGen');
const moduleGate = require('../dist/utils/fullenrichModule');
const socket = require('../dist/utils/socket');
const leadGenLogger = require('../dist/utils/leadGenLogger');
const { runLeadGeneration } = require('../dist/controllers/leadsController/leadGenSelector');
const Users = require('../dist/models/Users').default;
const { database } = require('../dist/configs/database/database');
const Invitations = require('../dist/models/Invitations').default;
const password = require('../dist/utils/services/password');
const deal = require('../dist/controllers/usersControllers/deals/createDeal');
const { AcceptInvite } = require('../dist/controllers/invitations/AcceptInvite');

test('rollout enables existing organizations and sets the database default atomically', async () => {
  const calls = [];
  const transaction = {};
  const queryInterface = {
    sequelize: { transaction: async (callback) => callback(transaction) },
    changeColumn: async (...args) => calls.push(['changeColumn', ...args]),
    bulkUpdate: async (...args) => calls.push(['bulkUpdate', ...args]),
  };
  await migration.up(queryInterface, { BOOLEAN: 'boolean' });
  assert.deepEqual(calls, [
    ['changeColumn', 'Organizations', 'fullenrich_module',
      { type: 'boolean', allowNull: false, defaultValue: true }, { transaction }],
    ['bulkUpdate', 'Organizations', { fullenrich_module: true },
      { fullenrich_module: false }, { transaction }],
  ]);
  assert.equal(FEATURES.fullenrich.default, true);

  calls.length = 0;
  await migration.down(queryInterface, { BOOLEAN: 'boolean' });
  assert.deepEqual(calls, [
    ['changeColumn', 'Organizations', 'fullenrich_module',
      { type: 'boolean', allowNull: false, defaultValue: false }],
  ]);
});

test('lead generation uses FullEnrich even when the legacy model setting is Apollo', async (t) => {
  const previous = process.env.LEADGEN_MODEL;
  process.env.LEADGEN_MODEL = 'v2';
  t.after(() => {
    if (previous === undefined) delete process.env.LEADGEN_MODEL;
    else process.env.LEADGEN_MODEL = previous;
  });
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: 'not_started' }));
  t.mock.method(leadGenLogger, 'withLeadGenContext', async (_id, context, callback) => {
    assert.equal(context.version, 'fullenrich');
    return callback();
  });
  t.mock.method(leadGenLogger, 'getLeadGenLogger', () => ({ info() {}, error() {} }));
  const run = t.mock.method(fullenrich, 'fullenrichLeadGen', async () => null);
  assert.equal(await runLeadGeneration('user-1', 10, true, true, 'test'), null);
  assert.deepEqual(run.mock.calls[0].arguments, ['user-1', 10, true, true]);
});

test('a disabled FullEnrich organization fails without using Apollo', async (t) => {
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: 'not_started' }));
  const update = t.mock.method(CustomerPref, 'update', async () => [1]);
  t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => false);
  const emit = t.mock.method(socket, 'emitLeadGenerationStatus', () => {});
  t.mock.method(leadGenLogger, 'withLeadGenContext', async (_id, _context, callback) => callback());
  t.mock.method(leadGenLogger, 'getLeadGenLogger', () => ({ info() {}, error() {} }));
  assert.equal(await runLeadGeneration('user-1', 10), null);
  assert.equal(update.mock.calls[0].arguments[0].leadsGenerationStatus, 'failed');
  assert.equal(emit.mock.calls[0].arguments[1].status, 'failed');
  assert.match(emit.mock.calls[0].arguments[1].message, /not enabled/);
});

test('accepting an invitation starts FullEnrich in the background after creating preferences', async (t) => {
  const events = [];
  const invitation = {
    email: 'new@example.com',
    organization_id: 'org-1',
    inviter_id: 'inviter-1',
    ICP: { industry: 'Banking' },
    BP: {},
    territories: [],
    organization: { name: 'Example', plan: 'free' },
  };
  t.mock.method(database, 'transaction', async (run) => run({}));
  t.mock.method(Invitations, 'update', async (values) => {
    events.push('accepted');
    assert.equal(values.status, 'accepted');
    return [1];
  });
  t.mock.method(Invitations, 'findOne', async () => invitation);
  t.mock.method(Users, 'findOne', async ({ where }) =>
    where.id ? { id: 'inviter-1', role: 'user', orgRole: 'owner', organization_id: 'org-1' } : null);
  t.mock.method(Users, 'create', async () => ({ id: 'user-1', email: 'new@example.com', password: 'hashed' }));
  t.mock.method(password, 'hashPassword', async () => 'hashed');
  t.mock.method(CustomerPref, 'create', async () => { events.push('preferences'); });
  t.mock.method(CustomerPref, 'findOne', async () => ({ leadsGenerationStatus: 'not_started' }));
  t.mock.method(deal, 'createDeal', async () => {});
  t.mock.method(leadGenLogger, 'withLeadGenContext', async (id, context, callback) => {
    assert.equal(id, 'user-1');
    assert.equal(context.version, 'fullenrich');
    assert.equal(context.trigger, 'invitation_accepted');
    return callback();
  });
  t.mock.method(leadGenLogger, 'getLeadGenLogger', () => ({ info() {}, error() {} }));
  let finishGeneration;
  const generation = new Promise((resolve) => { finishGeneration = resolve; });
  const search = t.mock.method(fullenrich, 'fullenrichLeadGen', async (...args) => {
    events.push('generation');
    assert.deepEqual(args, ['user-1', 10, false, false]);
    return generation;
  });
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  await AcceptInvite({ body: { token: 'token', password: 'password', firstName: 'New', lastName: 'User' } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.user.password, undefined);
  assert.deepEqual(events, ['accepted', 'preferences', 'generation']);
  assert.equal(search.mock.calls.length, 1);
  finishGeneration(null);
});

test('an invalid invitation does not start lead generation', async (t) => {
  t.mock.method(Invitations, 'findOne', async () => null);
  const search = t.mock.method(fullenrich, 'fullenrichLeadGen', async () => null);
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  await AcceptInvite({ body: { token: 'invalid', password: 'password', firstName: 'New', lastName: 'User' } }, response);
  assert.equal(response.statusCode, 404);
  assert.equal(search.mock.calls.length, 0);
});
