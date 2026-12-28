'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const { getOrganization } = require('../dist/controllers/organizationsControllers/getOrganization');
const { updateOrganization } = require('../dist/controllers/organizationsControllers/updateOrganization');
const { updateMemberRole } = require('../dist/controllers/organizationsControllers/updateMemberRole');
const { inviteUser } = require('../dist/controllers/organizationsControllers/inviteUser');
const { updateUserProfile } = require('../dist/controllers/usersControllers/profileController');

const call = async (handler, { params = {}, body = {} } = {}) => {
  const response = { status(code) { this.code = code; return this; }, json(sent) { this.body = sent; return this; } };
  await handler({ user: { id: 'me' }, organization: { organization_id: 'o1', role: 'admin', features: new Set(['moments']) }, params: { organization_id: 'o1', ...params }, body }, response);
  return response;
};

test('the member list asks only for safe fields', async (t) => {
  t.mock.method(Organizations, 'findOne', async () => Organizations.build({ organization_id: 'o1', name: 'Org' }));
  const find = t.mock.method(Users, 'findAll', async () => [Users.build({ id: 'me', firstName: 'A' })]);
  const response = await call(getOrganization);
  assert.equal(response.code, 200);
  assert.deepEqual(response.body.data.organization.features, ['moments']);
  const { attributes } = find.mock.calls[0].arguments[0];
  assert.ok(attributes.includes('email') && !attributes.includes('password'));
});

test('an organization admin cannot change the plan or modules', async (t) => {
  let saved;
  t.mock.method(Organizations, 'findOne', async () => ({ update: async (data) => { saved = data; } }));
  const body = { name: ' New ', country: 'France', plan: 'Scale-Yearly', subscriptionEndDate: '2099-01-01', imModule: true, basicModules: true, demoAccount: true };
  assert.equal((await call(updateOrganization, { body })).code, 200);
  assert.deepEqual(saved, { name: 'New', country: 'France' });
  assert.equal((await call(updateOrganization, { body: { name: ' ' } })).code, 400);
});

test('roles are changed by admins only, never their own or the owner\'s', async (t) => {
  let member = { id: 'u2', orgRole: 'member', update: async (data) => Object.assign(member, data) };
  const find = t.mock.method(Users, 'findOne', async ({ where }) => member);
  const change = (role, user_id = 'u2') => call(updateMemberRole, { params: { user_id }, body: { role } });

  assert.equal((await change('admin')).code, 200);
  assert.equal(member.orgRole, 'admin');
  // The lookup stays inside the organization.
  assert.ok(find.mock.calls.every(({ arguments: [{ where }] }) => where.organization_id === 'o1'));
  assert.equal((await change('boss')).code, 400);
  // Only the owner passes on ownership.
  assert.equal((await change('owner')).code, 403);
  assert.equal((await change('member', 'me')).code, 400);
  member.orgRole = 'owner';
  assert.equal((await change('member')).code, 403);
  member = null;
  assert.equal((await change('member')).code, 404);
  assert.equal((await call(inviteUser, { body: { email: 'a@example.org', role: 'owner' } })).code, 400);
});

test('people can change their name and phone, and nothing else', async (t) => {
  let saved;
  t.mock.method(Users, 'findOne', async () => ({
    update: async (data) => { saved = data; },
    get: () => ({ id: 'me', firstName: 'Ada', password: 'hash' }),
  }));
  const response = await call(updateUserProfile, { body: { firstName: ' Ada ', phone: '', email: 'x@example.org', role: 'admin', orgRole: 'owner' } });
  assert.equal(response.code, 200);
  assert.deepEqual(saved, { firstName: 'Ada', phone: null });
  assert.ok(!JSON.stringify(response.body).includes('hash'));
  for (const body of [{ firstName: ' ' }, { lastName: 5 }, { phone: '1'.repeat(41) }]) {
    assert.equal((await call(updateUserProfile, { body })).code, 400);
  }
});
