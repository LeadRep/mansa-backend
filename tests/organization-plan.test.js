'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Every file that talks to Stripe shares this stand-in. Signatures are checked by the real library.
const { webhooks } = require('stripe')('sk_test_unused');
const stripe = { checkout: { sessions: {} }, subscriptions: {}, webhooks };
const load = Module._load;
Module._load = function (name, ...rest) {
  return name === 'stripe' ? () => stripe : load.call(this, name, ...rest);
};
const { payment: startPayment, successPayment } = require('../dist/controllers/paymentControllers/pay');
const { customerPreferenceAllowanceRefresh } = require('../dist/utils/services/customerPreferenceAllowanceRefresh');
const { stripeWebhook } = require('../dist/controllers/paymentControllers/stripeWebhook');
const { newUserSequence } = require('../dist/utils/services/newUserSequence');
Module._load = load;

const { database } = require('../dist/configs/database/database');
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const Payment = require('../dist/models/Payments').default;
const Invitations = require('../dist/models/Invitations').default;
const NewUsersSequence = require('../dist/models/NewUsersSequence').default;
const selector = require('../dist/controllers/leadsController/leadGenSelector');
const { isPaidPlan, paidPlanOf } = require('../dist/utils/organizationPlan');
const { updateUser } = require('../dist/controllers/adminControllers/users');

const reply = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

test('the plan comes from the organization, and "free" is not a paid plan', () => {
  for (const plan of [null, undefined, '', ' ', 'free', 'Free']) assert.equal(isPaidPlan(plan), false);
  assert.equal(paidPlanOf({ subscriptionName: 'Team-Monthly', organization: { plan: 'free' } }), null);
  assert.equal(paidPlanOf({ subscriptionName: null, organization: { plan: 'Team-Monthly' } }), 'Team-Monthly');
});

const unix = (date) => Date.parse(date) / 1000;
/** A subscription as Stripe sends it. */
const subscription = (id, status, amount = 14900) => ({
  id, status, customer: 'cus_1', start_date: unix('2026-12-10T12:00:00Z'),
  items: { data: [{ price: { id: 'price', unit_amount: amount }, current_period_end: unix('2027-01-10T12:00:00Z') }] },
});

const setupPayment = (t, { payment = { id: 'p1', status: '', session_id: 'cs_1', user_id: 'me' }, claimed = 1, amount = 14900 } = {}) => {
  stripe.checkout.sessions.retrieve = t.mock.fn(async () => ({ payment_status: 'paid', subscription: 'sub_1' }));
  stripe.subscriptions.retrieve = t.mock.fn(async () => subscription('sub_1', 'active', amount));
  t.mock.method(database, 'transaction', async (run) => run({}));
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'o1', update: async () => {} }));
  t.mock.method(Users, 'findOne', async () => ({ get: () => ({ id: 'me', password: 'hash', organization: { plan: 'Team-Monthly' } }) }));
  t.mock.method(NewUsersSequence, 'destroy', async () => 0);
  t.mock.method(Payment, 'findByPk', async () => null);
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
  assert.equal(values.stripeSubscriptionId, 'sub_1');
  assert.equal(values.subscriptionEndDate.toISOString(), '2027-01-10T12:00:00.000Z');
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

/** Organizations saved in memory, found by their subscription. */
const setupOrganizations = (t, rows, inStripe, payments = []) => {
  const organizations = rows.map((row) => ({ organization_id: row.stripeSubscriptionId ?? row.plan, ...row, async update(values) { Object.assign(this, values); } }));
  t.mock.method(database, 'transaction', async (run) => run({ LOCK: { UPDATE: 'UPDATE' } }));
  t.mock.method(Organizations, 'findOne', async ({ where }) => organizations.find((org) => org.stripeSubscriptionId === where.stripeSubscriptionId) ?? null);
  t.mock.method(Organizations, 'findAll', async () => organizations);
  t.mock.method(Users, 'findAll', async () => [{ id: 'me' }]);
  t.mock.method(Payment, 'findAll', async () => payments.map((id) => ({ session: { subscription: id } })));
  stripe.subscriptions.retrieve = t.mock.fn(async (id) => {
    if (!inStripe[id]) throw new Error('Stripe is unavailable');
    return inStripe[id];
  });
  const query = t.mock.method(database, 'query', async () => [[], 1]);
  return { organizations, granted: () => query.mock.calls.map(({ arguments: [, { replacements }] }) => replacements.allowance) };
};

const send = async (type, id, { secret = 'whsec_test', signedWith = 'whsec_test' } = {}) => {
  process.env.STRIPE_WEBHOOK_SECRET = secret;
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type, data: { object: { id } } });
  const signature = webhooks.generateTestHeaderString({ payload, secret: signedWith });
  const response = reply();
  await stripeWebhook({ body: Buffer.from(payload), header: () => signature }, response);
  return response.code;
};

test('the webhook only accepts events signed by Stripe', async (t) => {
  setupOrganizations(t, [], {});
  assert.equal(await send('customer.subscription.updated', 'sub_1', { signedWith: 'whsec_other' }), 400);
  assert.equal(await send('customer.subscription.updated', 'sub_1', { secret: '' }), 500);
  assert.equal(Organizations.findOne.mock.calls.length, 0);
  assert.equal(await send('invoice.created', 'in_1'), 200);
});

test('a checkout counts even if the buyer never returns to the app', async (t) => {
  const calls = setupPayment(t);
  assert.equal(await send('checkout.session.completed', 'cs_1'), 200);
  assert.equal(calls.organization.mock.calls[0].arguments[0].plan, 'Team-Monthly');
  assert.equal(calls.generate.mock.calls.length, 1);
  calls.find.mock.mockImplementation(async () => null);
  assert.equal(await send('checkout.session.completed', 'cs_unknown'), 200);
  assert.equal(calls.organization.mock.calls.length, 1);
});

test('a free checkout counts, an unpaid one does not', async (t) => {
  const calls = setupPayment(t);
  stripe.checkout.sessions.retrieve = async () => ({ payment_status: 'unpaid', subscription: 'sub_1' });
  assert.equal((await pay()).body.message, 'Payment failed');
  assert.equal(calls.claim.mock.calls.length, 0);
  stripe.checkout.sessions.retrieve = async () => ({ payment_status: 'no_payment_required', subscription: 'sub_1' });
  assert.equal((await pay()).code, 200);
  assert.equal(calls.organization.mock.calls.length, 1);
});

test('renewals move the end date, late payments keep the plan, and cancellations end it', async (t) => {
  const nextRefresh = new Date();
  const inStripe = { sub_1: subscription('sub_1', 'active') };
  const { organizations: [org], granted } = setupOrganizations(t, [{ plan: 'Team-Monthly', stripeSubscriptionId: 'sub_1', nextRefresh, subscriptionStartDate: 'kept' }], inStripe);

  await send('customer.subscription.updated', 'sub_1');
  assert.equal(org.subscriptionEndDate.toISOString(), '2027-01-10T12:00:00.000Z');
  assert.deepEqual([org.plan, org.nextRefresh], ['Team-Monthly', nextRefresh]);

  inStripe.sub_1 = subscription('sub_1', 'past_due');
  await send('customer.subscription.updated', 'sub_1');
  assert.equal(org.plan, 'Team-Monthly');
  assert.deepEqual(granted(), []);

  inStripe.sub_1 = subscription('sub_1', 'unpaid');
  await send('customer.subscription.updated', 'sub_1');
  assert.deepEqual([org.plan, org.nextRefresh], ['free', null]);

  // Paid after all.
  inStripe.sub_1 = subscription('sub_1', 'active');
  await send('customer.subscription.updated', 'sub_1');
  assert.equal(org.plan, 'Team-Monthly');
  assert.ok(org.nextRefresh > new Date());
  assert.deepEqual(granted(), [1600]);

  inStripe.sub_1 = { ...subscription('sub_1', 'canceled'), ended_at: unix('2026-12-20T00:00:00Z') };
  await send('customer.subscription.deleted', 'sub_1');
  // A late "updated" event changes nothing: Stripe is asked for the current state.
  await send('customer.subscription.updated', 'sub_1');
  assert.deepEqual([org.plan, org.subscriptionEndDate.toISOString()], ['free', '2026-12-20T00:00:00.000Z']);
  assert.ok(org.subscriptionStartDate);
});

test('only a better plan gives more allowance right away, and an unknown price changes no plan', async (t) => {
  const inStripe = {};
  const { organizations: [org], granted } = setupOrganizations(t, [{ plan: 'Team-Monthly', stripeSubscriptionId: 'sub_1' }], inStripe);
  for (const [amount, plan] of [[34900, 'Scale-Monthly'], [5900, 'Growth-Monthly'], [59900, 'Growth-Yearly'], [1, 'Growth-Yearly']]) {
    inStripe.sub_1 = subscription('sub_1', 'active', amount);
    assert.equal(await send('customer.subscription.updated', 'sub_1'), 200);
    assert.equal(org.plan, plan);
  }
  assert.deepEqual(granted(), [4000]);
});

test('ending one of two subscriptions keeps the plan of the other', async (t) => {
  const { organizations: [org] } = setupOrganizations(t,
    [{ plan: 'Team-Monthly', stripeSubscriptionId: 'new' }],
    { new: subscription('new', 'canceled'), old: subscription('old', 'active', 5900), older: subscription('older', 'canceled') },
    ['new', 'older', 'old']);
  await send('customer.subscription.deleted', 'new');
  assert.deepEqual([org.plan, org.stripeSubscriptionId], ['Growth-Monthly', 'old']);
});

test('buying another plan ends the previous subscription, and an old checkout ends nothing', async (t) => {
  const inStripe = { new: subscription('new', 'active'), old: subscription('old', 'active', 5900), late: subscription('late', 'past_due', 5900), gone: subscription('gone', 'canceled') };
  setupOrganizations(t, [{ plan: 'Team-Monthly', stripeSubscriptionId: 'new' }], inStripe, ['new', 'old', 'late', 'gone']);
  let checkout = 'old';
  const paid = { id: 'p1', status: 'paid' };
  t.mock.method(Payment, 'findOne', async () => paid);
  t.mock.method(Payment, 'findByPk', async () => ({ session: { subscription: checkout } }));
  stripe.subscriptions.cancel = t.mock.fn(async () => { throw new Error('Stripe is unavailable'); });
  const cancelled = () => stripe.subscriptions.cancel.mock.calls.map((call) => call.arguments);

  assert.equal(await send('checkout.session.completed', 'cs_1'), 200);
  assert.deepEqual(cancelled(), []);

  // Stripe sends the event again when cancelling failed.
  checkout = 'new';
  assert.equal(await send('checkout.session.completed', 'cs_1'), 500);
  stripe.subscriptions.cancel = t.mock.fn(async (id) => { inStripe[id] = subscription(id, 'canceled'); });
  assert.equal(await send('checkout.session.completed', 'cs_1'), 200);
  assert.deepEqual(cancelled(), [['old', { prorate: true, invoice_now: true }], ['late', { prorate: false, invoice_now: false }]]);
  assert.equal(await send('checkout.session.completed', 'cs_1'), 200);
  assert.equal(cancelled().length, 2);

  // If the new one has ended meanwhile, the other stays.
  Object.assign(inStripe, { new: subscription('new', 'canceled'), old: subscription('old', 'active', 5900) });
  await send('checkout.session.completed', 'cs_1');
  assert.equal(cancelled().length, 2);
});

test('a checkout reuses the customer, and the same plan cannot be bought twice', async (t) => {
  process.env.DEV_TEAM_MONTHLY_PRICE_ID = 'price';
  const inStripe = { sub_1: subscription('sub_1', 'active') };
  setupOrganizations(t, [], inStripe, ['sub_1', 'missing']);
  const retrieve = stripe.subscriptions.retrieve;
  stripe.subscriptions.retrieve = async (id) => {
    if (id === 'missing') throw Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
    return retrieve(id);
  };
  t.mock.method(Payment, 'create', async () => {});
  stripe.checkout.sessions.create = t.mock.fn(async () => ({ id: 'cs_1' }));
  const buy = async (plan) => {
    const response = reply();
    await startPayment({ user: { id: 'me' }, organization: { organization_id: 'o1' }, body: { plan } }, response);
    return [response.code, stripe.checkout.sessions.create.mock.calls.at(-1)?.arguments[0].customer];
  };
  assert.deepEqual(await buy(149), [409, undefined]);
  assert.deepEqual(await buy(59), [undefined, 'cus_1']);
  inStripe.sub_1.cancel_at_period_end = true;
  assert.deepEqual(await buy(149), [undefined, 'cus_1']);
  inStripe.sub_1 = subscription('sub_1', 'canceled');
  assert.deepEqual(await buy(149), [undefined, undefined]);
  assert.equal(stripe.checkout.sessions.create.mock.calls.length, 3);
});

test('events of a replaced subscription or a plan set by an admin are ignored, and failures are retried', async (t) => {
  const { organizations } = setupOrganizations(t, [{ plan: 'Team-Monthly', stripeSubscriptionId: 'new' }, { plan: 'Scale-Monthly', stripeSubscriptionId: null }], { old: subscription('old', 'canceled') });
  assert.equal(await send('customer.subscription.deleted', 'old'), 200);
  assert.deepEqual(organizations.map(({ plan }) => plan), ['Team-Monthly', 'Scale-Monthly']);
  assert.equal(await send('customer.subscription.deleted', 'new'), 500);
  assert.equal(organizations[0].plan, 'Team-Monthly');
});

test('the monthly refresh runs for paid organizations and catches missed cancellations', async (t) => {
  const { organizations, granted } = setupOrganizations(t, [
    { plan: 'free' },
    ...['active', 'late', 'cancelled', 'down'].map((id) => ({ plan: 'Team-Monthly', stripeSubscriptionId: id })),
    { plan: 'SalesRep-Monthly' },
  ], { active: subscription('active', 'active'), late: subscription('late', 'past_due'), cancelled: subscription('cancelled', 'canceled') });
  await customerPreferenceAllowanceRefresh();
  assert.deepEqual(organizations.filter(({ nextRefresh }) => nextRefresh > new Date()).map(({ organization_id }) => organization_id), ['active', 'SalesRep-Monthly']);
  assert.deepEqual(organizations.map(({ plan }) => plan), ['free', 'Team-Monthly', 'Team-Monthly', 'free', 'Team-Monthly', 'SalesRep-Monthly']);
  assert.deepEqual(granted(), [1600, 100]);
});

test('emails for new users skip customers, former customers and invited people', async (t) => {
  const user = (id, organization = { plan: 'free' }) => ({ id, email: `${id}@Example.org`, organization });
  t.mock.method(Users, 'findAll', async () => [
    user('new'), user('customer', { plan: 'Team-Monthly' }), user('former', { plan: 'free', subscriptionStartDate: new Date() }), user('invited'),
  ]);
  t.mock.method(Invitations, 'findAll', async () => [{ email: 'invited@example.org' }]);
  const done = { date: new Date(), status: 'sent' };
  const looked = t.mock.method(NewUsersSequence, 'findOne', async () => ({ first_sequence: done, second_sequence: done, third_sequence: done }));
  await newUserSequence();
  assert.deepEqual(looked.mock.calls.map(({ arguments: [{ where }] }) => where.user_id), ['new']);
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
  assert.equal(upgraded.stripeSubscriptionId, null);
  assert.ok(upgraded.nextRefresh > new Date());
  assert.equal(await save({ firstName: 'Ada' }), undefined);
  assert.equal(await save({ subscriptionName: null }), undefined);
  organization.plan = 'Team-Monthly';
  assert.deepEqual(await save({ subscriptionName: '' }), { plan: 'free', stripeSubscriptionId: null, nextRefresh: null });
});
