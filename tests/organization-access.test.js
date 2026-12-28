'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const OrganizationFeature = require('../dist/models/OrganizationFeature').default;
const { FEATURES, featuresOf, featuresForClient } = require('../dist/utils/organizationFeatures');
const { requireFeature, requireOrgRole } = require('../dist/middlewares/organizationAccess');
const { userAuth } = require('../dist/middlewares/userAuth');
const { adminAuth } = require('../dist/middlewares/adminAuth');
const { generateToken } = require('../dist/utils/services/token');
const { updateOrganizationFeature } = require('../dist/controllers/adminControllers/organizations');
const { getUserDetails } = require('../dist/controllers/adminControllers/users');
const { CustomerPref } = require('../dist/models/CustomerPref');
const aciRoutes = require('../dist/routes/aciRoutes').default;
const adminRoutes = require('../dist/routes/adminRoutes').default;
const organizationsRoutes = require('../dist/routes/organizationsRoutes').default;

const reply = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });
const run = (guard, request) => {
  const response = reply();
  let passed = false;
  guard(request, response, () => { passed = true; });
  return passed || response.code;
};
const on = (...features) => ({ organization: { features: new Set(features) } });

test('a saved switch wins over the default, and unknown rows are ignored', () => {
  assert.deepEqual([...featuresOf({})], ['fullenrich']);
  assert.deepEqual([...featuresOf({ featureRows: [
    { feature: 'fullenrich', enabled: false }, { feature: 'moments', enabled: true }, { feature: 'retired', enabled: true },
  ] })], ['moments']);
  const client = featuresForClient(new Set(['institutional_leads']));
  assert.deepEqual(client.features, ['institutional_leads']);
  assert.deepEqual([client.imModule, client.momentsModule], [true, false]);
});

test('signing in loads the organization once, for the whole request', async (t) => {
  const find = t.mock.method(Users, 'findOne', async () => ({
    id: 'u1', orgRole: 'admin',
    organization: { organization_id: 'o1', name: 'Org', plan: 'Team-Monthly', featureRows: [{ feature: 'moments', enabled: true }] },
  }));
  t.mock.method(Users, 'update', async () => [1]);
  const request = { headers: { authorization: `Bearer ${generateToken({ id: 'u1', email: 'a@example.org', role: 'user' })}` } };
  let passed = false;
  await userAuth(request, reply(), () => { passed = true; });
  assert.ok(passed);
  assert.equal(find.mock.calls.length, 1);
  assert.deepEqual(request.organization, {
    organization_id: 'o1', name: 'Org', plan: 'Team-Monthly', nextRefresh: null, role: 'admin', features: new Set(['fullenrich', 'moments']),
  });
});

test('a feature guard follows the organization, and only institutional leads open in test', (t) => {
  const env = process.env.APP_ENV;
  t.after(() => { if (env === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = env; });
  const routes = aciRoutes.stack.filter((layer) => layer.route);
  assert.equal(routes.length, 10);
  for (const { route } of routes) {
    assert.equal(route.stack[0].handle, userAuth);
    const guard = route.stack[1].handle;
    process.env.APP_ENV = 'production';
    assert.equal(run(guard, on('moments')), 403, route.path);
    assert.equal(run(guard, {}), 403);
    assert.equal(run(guard, on('institutional_leads')), true);
    process.env.APP_ENV = 'test';
    assert.equal(run(guard, on()), true);
  }
  assert.equal(run(requireFeature('moments'), on()), 403);
});

test('organization routes accept members of that organization, and only admins for changes', () => {
  const request = (role, organization_id = 'o1') => ({ params: { organization_id: 'o1' }, organization: { organization_id, role } });
  const expected = { getOrganization: 'member', updateOrganization: 'admin', inviteUser: 'admin', updateMemberRole: 'admin', listInvitations: 'admin', cancelInvitation: 'admin', removeOrganizationMember: 'admin' };
  const routes = organizationsRoutes.stack.map(({ route }) => route.stack.map((layer) => layer.handle));
  assert.deepEqual(routes.map((handlers) => handlers[2].name).sort(), Object.keys(expected).sort());
  for (const [login, guard, handler] of routes) {
    assert.equal(login, userAuth);
    assert.equal(run(guard, request('admin')), true);
    assert.equal(run(guard, request('owner')), true);
    assert.equal(run(guard, request('member')), expected[handler.name] === 'member' ? true : 403, handler.name);
    assert.equal(run(guard, request('admin', 'other')), 403);
    assert.equal(run(guard, { params: {} }), 403);
  }
  assert.equal(run(requireOrgRole('member'), { params: { organization_id: 'o1' } }), 403);
});

test('admins see every feature and can switch the known ones', async (t) => {
  const guard = adminRoutes.stack.findIndex((layer) => layer.handle === adminAuth);
  const route = adminRoutes.stack.findIndex((layer) => layer.route?.path === '/organizations/:organizationId/features/:feature');
  assert.ok(guard >= 0 && route > guard);

  let organization = { organization_id: 'o1', name: 'Org', plan: 'free', featureRows: [{ feature: 'moments', enabled: true }] };
  t.mock.method(Organizations, 'findByPk', async () => organization);
  const save = t.mock.method(OrganizationFeature, 'upsert', async () => {});
  const change = async (feature, enabled) => {
    const response = reply();
    await updateOrganizationFeature({ params: { organizationId: 'o1', feature }, body: { enabled } }, response);
    return response.code;
  };
  assert.equal(await change('moments', true), 200);
  assert.deepEqual(save.mock.calls[0].arguments[0], { organization_id: 'o1', feature: 'moments', enabled: true });
  assert.equal(await change('moments', 'yes'), 400);
  for (const unknown of ['bakery', 'toString']) assert.equal(await change(unknown, true), 404);

  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'o1', get: () => ({ id: 'u1' }) }));
  t.mock.method(CustomerPref, 'findOne', async () => null);
  const details = reply();
  await getUserDetails({ params: { id: 'u1' } }, details);
  const { features } = details.body.data.organization;
  assert.deepEqual(features.map(({ key }) => key), Object.keys(FEATURES));
  assert.deepEqual(features.filter(({ enabled }) => enabled).map(({ key }) => key), ['fullenrich', 'moments']);

  organization = null;
  assert.equal(await change('moments', true), 404);
  assert.equal(save.mock.calls.length, 1);
});
