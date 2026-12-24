'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const Users = require('../dist/models/Users').default;
const LoginLinkToken = require('../dist/models/LoginLinkToken').default;
const { createLoginLink } = require('../dist/utils/services/loginLink');
const { autologin } = require('../dist/controllers/usersControllers/autologin');
const { adminAuth } = require('../dist/middlewares/adminAuth');
const usersRoutes = require('../dist/routes/usersRoutes').default;

const response = () => ({
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

const login = async (body) => {
  const res = response();
  await autologin({ body }, res);
  return res;
};

function setup(t, role = 'user') {
  const rows = [];
  t.mock.method(LoginLinkToken, 'create', async (row) => {
    rows.push({ id: `row-${rows.length}`, ...row });
  });
  t.mock.method(LoginLinkToken, 'findOne', async ({ where }) =>
    rows.find((r) => r.tokenHash === where.tokenHash && r.expiresAt > where.expiresAt[Op.gt]) || null);
  t.mock.method(LoginLinkToken, 'destroy', async ({ where }) => {
    if (!where.id) return 0;
    const index = rows.findIndex((r) => r.id === where.id);
    if (index < 0) return 0;
    rows.splice(index, 1);
    return 1;
  });
  const user = { id: 'user-1', email: 'user@example.org', role, password: 'hash' };
  const findUser = t.mock.method(Users, 'findOne', async () => ({ ...user, get: () => user }));
  return { rows, findUser };
}

const newToken = async () => (await createLoginLink('user-1')).split('#')[1];

test('a user ID alone cannot sign in', async (t) => {
  const { findUser } = setup(t);
  for (const body of [{ userId: 'user-1' }, { token: 'user-1' }, { token: { a: 1 } }, {}, undefined]) {
    const res = await login(body);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.data, null);
  }
  assert.equal(findUser.mock.callCount(), 0);
});

test('a link signs in once, stores only a hash and hides the password', async (t) => {
  const { rows } = setup(t);
  const link = await createLoginLink('user-1');
  const token = link.split('#')[1];
  assert.ok(!link.includes('user-1'));
  assert.ok(!JSON.stringify(rows).includes(token));

  const first = await login({ token });
  assert.equal(first.statusCode, 200);
  assert.ok(first.body.data.token);
  assert.equal(first.body.data.user.password, undefined);
  assert.equal((await login({ token })).statusCode, 401);
});

test('simultaneous use of one link signs in only once', async (t) => {
  setup(t);
  const token = await newToken();
  const codes = (await Promise.all([login({ token }), login({ token })])).map((r) => r.statusCode);
  assert.deepEqual(codes.sort(), [200, 401]);
});

test('expired links and admin accounts are rejected', async (t) => {
  const { rows } = setup(t, 'admin');
  assert.equal((await login({ token: await newToken() })).statusCode, 401);
  const expired = await newToken();
  rows[0].expiresAt = new Date(Date.now() - 1000);
  assert.equal((await login({ token: expired })).statusCode, 401);
});

test('emails fall back to the sign-in page if a link cannot be stored', async (t) => {
  setup(t);
  t.mock.method(LoginLinkToken, 'create', async () => { throw new Error('no table'); });
  assert.match(await createLoginLink('user-1'), /\/signin$/);
});

test('lead classification requires an admin', () => {
  const layer = usersRoutes.stack.find((l) => l.route?.path === '/classifyLeads');
  assert.equal(layer.route.stack[0].handle, adminAuth);
});
