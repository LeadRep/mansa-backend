'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Both files that talk to Stripe share this stand-in.
const stripe = { checkout: { sessions: {} }, subscriptions: {} };
const load = Module._load;
Module._load = function (name, ...rest) {
  return name === 'stripe' ? () => stripe : load.call(this, name, ...rest);
};
const { successPayment } = require('../dist/controllers/paymentControllers/pay');
const { customerPreferenceAllowanceRefresh } = require('../dist/utils/services/customerPreferenceAllowanceRefresh');
Module._load = load;

const { database } = require('../dist/configs/database/database');
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const Payment = require('../dist/models/Payments').default;
const NewUsersSequence = require('../dist/models/NewUsersSequence').default;
const selector = require('../dist/controllers/leadsController/leadGenSelector');
const { isPaidPlan, paidPlanOf } = require('../dist/utils/organizationPlan');
const { requireImModule } = require('../dist/middlewares/requireImModule');
const aciRoutes = require('../dist/routes/aciRoutes').default;
const { updateUser } = require('../dist/controllers/adminControllers/users');

const reply = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

test('the plan comes from the organization, and "free" is not a paid plan', () => {
  for (const plan of [null, undefined, '', ' ', 'free', 'Free']) assert.equal(isPaidPlan(plan), false);
  assert.equal(paidPlanOf({ subscriptionName: 'Team-Monthly', organization: { plan: 'free' } }), null);
  assert.equal(paidPlanOf({ subscriptionName: null, organization: { plan: 'Team-Monthly' } }), 'Team-Monthly');
});

const setupPayment = (t, { payment = { id: 'p1', status: '' }, claimed = 1, amount = 14900 } = {}) => {
  stripe.checkout.sessions.retrieve = t.mock.fn(async () => ({ payment_status: 'paid', subscription: 'sub_1' }));
  stripe.subscriptions.retrieve = t.mock.fn(async () => ({
    plan: { id: 'price', amount, interval: 'month' }, start_date: Date.UTC(2026, 11, 10, 12) / 1000, customer: 'cus_1',
  }));
  t.mock.method(database, 'transaction', async (run) => run({}));
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'o1', update: async () => {} }));
  t.mock.method(Users, 'findOne', async () => ({ get: () => ({ id: 'me', password: 'hash', organization: { plan: 'Team-Monthly' } }) }));
  t.mock.method(NewUsersSequence, 'findOne', async () => null);
  return {
    find: t.mock.method(Payment, 'findOne', async () => payment),
    claim: t.mock.method(Payment, 'update', async () => [claimed]),
    organization: t.mock.method(Organizations, 'update', async () => [1]),
    grant: t.mock.method(database, 'query', async () => [[], 1]),
    generate: t.mock.method(selector, 'runLeadGeneration', async () => null),
  };
};
const pay = async (sessionId = 'cs_1') => {
  const response = reply();
  await successPayment({ user: { id: 'me' }, body: { sessionId } }, response);
  return response;
};

test('a payment gives the whole organization its plan, allowance and next refresh', async (t) => {
  const calls = setupPayment(t);
  const response = await pay();
  assert.equal(response.code, 200);
  assert.equal(response.body.data.user.subscriptionName, 'Team-Monthly');
  assert.equal(response.body.data.user.password, undefined);
  const [values, { where }] = calls.organization.mock.calls[0].arguments;
  assert.equal(where.organization_id, 'o1');
  assert.equal(values.plan, 'Team-Monthly');
  assert.equal(values.nextRefresh.getMonth(), 0);
  assert.deepEqual(calls.grant.mock.calls[0].arguments[1].replacements, { allowance: 1600, organizationId: 'o1' });
  assert.equal(calls.generate.mock.calls.length, 1);
});

test('a payment cannot be used twice', async (t) => {
  for (const options of [{ payment: { id: 'p1', status: 'paid' } }, { claimed: 0 }]) {
    const calls = setupPayment(t, options);
    assert.equal((await pay()).code, 200);
    for (const name of ['organization', 'grant', 'generate']) assert.equal(calls[name].mock.calls.length, 0, name);
    t.mock.restoreAll();
  }
});

test('a payment started by someone else, or none at all, is refused', async (t) => {
  const calls = setupPayment(t, { payment: null });
  assert.equal((await pay()).code, 404);
  assert.deepEqual(calls.find.mock.calls[0].arguments[0].where, { session_id: 'cs_1', user_id: 'me' });
  assert.equal((await pay({ ne: '' })).code, 404);
  assert.equal(stripe.checkout.sessions.retrieve.mock.calls.length, 0);
  assert.equal(calls.claim.mock.calls.length, 0);
});

test('an unknown price leaves the payment usable', async (t) => {
  const calls = setupPayment(t, { amount: 1 });
  assert.equal((await pay()).code, 500);
  assert.equal(calls.claim.mock.calls.length, 0);
});

test('the monthly refresh runs for paid organizations whose subscription is active', async (t) => {
  const refreshed = [];
  const org = (organization_id, plan) => ({ organization_id, plan, update: async ({ nextRefresh }) => {
    assert.ok(nextRefresh > new Date());
    refreshed.push(organization_id);
  } });
  t.mock.method(Organizations, 'findAll', async () => [
    org('free', 'free'), org('active', 'Team-Monthly'), org('cancelled', 'Team-Monthly'), org('down', 'Team-Monthly'), org('by-admin', 'SalesRep-Monthly'),
  ]);
  t.mock.method(Users, 'findAll', async ({ where }) => [{ id: where.organization_id }]);
  t.mock.method(Payment, 'findAll', async ({ where }) => {
    const [id] = where.user_id[Object.getOwnPropertySymbols(where.user_id)[0]];
    return id === 'by-admin' ? [] : [{ session: { subscription: id } }];
  });
  stripe.subscriptions.retrieve = async (id) => {
    if (id === 'down') throw new Error('Stripe is unavailable');
    return { status: id === 'cancelled' ? 'canceled' : 'active' };
  };
  const grant = t.mock.method(database, 'query', async () => [[], 1]);
  await customerPreferenceAllowanceRefresh();
  assert.deepEqual(refreshed, ['active', 'by-admin']);
  assert.deepEqual(grant.mock.calls.map(({ arguments: [, { replacements }] }) => replacements.allowance), [1600, 100]);
});

test('institutional leads need the module on every route', async (t) => {
  const env = process.env.APP_ENV;
  process.env.APP_ENV = 'production';
  t.after(() => { if (env === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = env; });
  let imModule = false;
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'o1' }));
  t.mock.method(Organizations, 'findByPk', async () => ({ imModule }));
  const run = async () => {
    const response = reply();
    let passed = false;
    await requireImModule({ user: { id: 'me' } }, response, () => { passed = true; });
    return passed || response.code;
  };
  assert.equal(await run(), 403);
  imModule = true;
  assert.equal(await run(), true);

  const routes = aciRoutes.stack.filter((layer) => layer.route);
  assert.equal(routes.length, 10);
  for (const { route } of routes) assert.equal(route.stack[1].handle, requireImModule, route.path);
});

test('changing the plan in the admin form changes the organization', async (t) => {
  let saved;
  const organization = { plan: 'free', nextRefresh: null, update: async (values) => { saved = values; } };
  t.mock.method(database, 'transaction', async (run) => run({}));
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'o1', update: async () => {} }));
  t.mock.method(Organizations, 'findByPk', async () => organization);
  const save = async (body) => { saved = undefined; await updateUser({ params: { id: 'u1' }, body }, reply()); return saved; };

  const upgraded = await save({ subscriptionName: 'Team-Monthly' });
  assert.equal(upgraded.plan, 'Team-Monthly');
  assert.ok(upgraded.nextRefresh > new Date());
  assert.equal(await save({ firstName: 'Ada' }), undefined);
  assert.equal(await save({ subscriptionName: null }), undefined);
  organization.plan = 'Team-Monthly';
  assert.deepEqual(await save({ subscriptionName: '' }), { plan: 'free', nextRefresh: null });
});
