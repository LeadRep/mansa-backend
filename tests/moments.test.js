'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op, UniqueConstraintError } = require('sequelize');
const Users = require('../dist/models/Users').default;
const Organizations = require('../dist/models/Organizations').default;
const { CustomerPref } = require('../dist/models/CustomerPref');
const { Leads } = require('../dist/models/Leads');
const Moment = require('../dist/models/Moment').default;
const MomentRun = require('../dist/models/MomentRun').default;
const MomentFirm = require('../dist/models/MomentFirm').default;
const MomentSetting = require('../dist/models/MomentSetting').default;
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const { detectMove } = require('../dist/utils/services/moments/detectMove');
const { scanMomentsForUser, startScanInBackground, runScheduledMomentScans, getMonthlyCreditCap } = require('../dist/utils/services/moments/scanMoments');
const { startMomentRun } = require('../dist/controllers/adminControllers/momentRuns');
const { requireMomentsModule } = require('../dist/middlewares/requireMomentsModule');
const { userAuth } = require('../dist/middlewares/userAuth');
const { adminAuth } = require('../dist/middlewares/adminAuth');
const momentsRoutes = require('../dist/routes/momentsRoutes').default;
const adminRoutes = require('../dist/routes/adminRoutes').default;

const NOW = new Date('2026-12-24T00:00:00Z');
const daysAgo = (days, from = NOW) => new Date(from.getTime() - days * 86400000).toISOString();
const job = (title, company, start, end) => ({
  title, company: { id: company, name: company, domain: `${company}.test` }, start_at: start,
  ...(end ? { end_at: end } : {}), is_current: !end,
});
const person = (id, current, past = []) => ({
  id, full_name: `Person ${id}`, location: { city: 'Berlin', country: 'Germany' },
  employment: { current, all: [current, ...past] },
});

test('a move to another firm keeps the dated evidence', () => {
  const move = detectMove(person('1', job('Head', 'new', daysAgo(10)), [
    job('Intern', 'older', daysAgo(3000), daysAgo(2000)),
    job('Analyst', 'old', daysAgo(1500), daysAgo(20)),
  ]), 90, NOW);
  assert.equal(move.type, 'new_company');
  assert.deepEqual([move.title, move.company_name, move.previous_title, move.previous_company_name],
    ['Head', 'new', 'Analyst', 'old']);
  assert.equal(move.started_on, '2026-12-14');
  assert.equal(move.location, 'Berlin, Germany');
});

test('a new role at the same firm is not reported as a new firm', () => {
  const move = detectMove(person('1', job('Head', 'same', daysAgo(10)), [
    job('Analyst', 'same', daysAgo(900), daysAgo(12)),
  ]), 90, NOW);
  assert.deepEqual([move.type, move.previous_title], ['new_role', 'Analyst']);
});

test('returning to a firm years later is a new firm, and side roles are not called previous', () => {
  const current = job('Head', 'same', daysAgo(10));
  const back = detectMove(person('1', current, [
    job('Analyst', 'same', daysAgo(3000), daysAgo(2000)), job('Lead', 'other', daysAgo(1900), daysAgo(15)),
  ]), 90, NOW);
  assert.deepEqual([back.type, back.previous_company_name], ['new_company', 'other']);
  const side = detectMove(person('1', current, [job('Board member', 'charity', daysAgo(500))]), 90, NOW);
  assert.equal(side.previous_company_name, null);
});

test('moves without a start date inside the window are ignored', () => {
  for (const start of [undefined, 'soon', daysAgo(91), daysAgo(-5)]) {
    assert.equal(detectMove(person('1', job('Head', 'new', start)), 90, NOW), null);
  }
  assert.equal(detectMove({ id: '1', full_name: 'A' }, 90, NOW), null);
});

function setup(t, { moments = true, fullenrich = true, pref = { ICP: { geographical_focus: 'Germany' }, BP: {} }, used = 0, pages = [], existing = [], firms = [], setting = null } = {}) {
  const updates = [];
  const created = [];
  t.mock.method(Users, 'findByPk', async () => ({ id: 'user-1', organization_id: 'org-1' }));
  t.mock.method(Organizations, 'findByPk', async () => ({ momentsModule: moments, fullenrichModule: fullenrich }));
  // A plain read-only object: any attempt to save the profile throws.
  t.mock.method(CustomerPref, 'findOne', async () => pref && Object.freeze({ ...pref }));
  t.mock.method(CustomerPref, 'update', async () => { throw new Error('profile must not change'); });
  t.mock.method(Leads, 'bulkCreate', async () => { throw new Error('leads must not change'); });
  t.mock.method(MomentFirm, 'findAll', async () => firms);
  t.mock.method(MomentSetting, 'findByPk', async () => setting);
  t.mock.method(MomentRun, 'update', async () => [0]);
  t.mock.method(MomentRun, 'sum', async () => used);
  const startRun = t.mock.method(MomentRun, 'create', async () => ({ id: 'run-1', update: async (v) => updates.push(v) }));
  t.mock.method(Moment, 'findAll', async () => existing);
  t.mock.method(Moment, 'bulkCreate', async (rows) => created.push(...rows));
  const search = t.mock.method(fullenrichService, 'searchPeople', async () => {
    const page = pages.shift();
    if (page instanceof Error || page?.status) throw page;
    return { data: page ?? { people: [], metadata: { credits: 0 } } };
  });
  return { updates, created, search, startRun };
}

test('nothing is searched while the switch, FullEnrich or the profile is missing', async (t) => {
  for (const options of [{ moments: false }, { fullenrich: false }, { pref: null }, { pref: { ICP: {}, BP: {} } }]) {
    const { search, startRun } = setup(t, options);
    assert.equal((await scanMomentsForUser('user-1')).status, 'skipped');
    assert.equal(search.mock.callCount(), 0);
    // A missing profile is recorded for admins; a closed switch is not.
    const recorded = startRun.mock.calls.map((call) => [call.arguments[0].status, call.arguments[0].reason]);
    assert.deepEqual(recorded, 'pref' in options ? [['skipped', 'no_profile']] : []);
    t.mock.restoreAll();
  }
});

test('a scan adds the job-change filter, stores moves and skips known ones', async (t) => {
  const now = new Date();
  const start = daysAgo(5, now);
  const { search, created, updates } = setup(t, {
    pages: [
      { people: [person('known', job('Head', 'a', start)), person('new', job('Head', 'b', start))], metadata: { credits: 0.25, search_after: 'next' } },
      { people: [person('stale', job('Head', 'c', daysAgo(400, now)))], metadata: { credits: 0.25 } },
    ],
    existing: [{ person_id: 'known', started_on: start.slice(0, 10) }],
  });
  const outcome = await scanMomentsForUser('user-1', 50);
  assert.deepEqual(outcome, { status: 'completed', momentsFound: 1, peopleChecked: 3, creditsUsed: 0.5 });
  assert.deepEqual(created.map((m) => [m.person_id, m.user_id, m.organization_id]), [['new', 'user-1', 'org-1']]);
  const [first, second] = search.mock.calls.map((c) => c.arguments[0]);
  assert.deepEqual(first.current_company_days_since_last_job_change, [{ min: 0, max: 90, exclude: false }]);
  assert.equal(first.person_locations[0].value, 'Germany');
  assert.equal(first.limit, 50);
  assert.equal(second.search_after, 'next');
  assert.equal(second.limit, 49);
  assert.equal(updates.at(-1).status, 'completed');
});

test('watched firms are searched first by buyer persona only, and hidden firms are excluded', async (t) => {
  const now = new Date();
  const start = daysAgo(5, now);
  const { search, created } = setup(t, {
    pref: { ICP: { geographical_focus: 'Germany', company_size: '11-50' }, BP: { role: 'CIO' } },
    firms: [{ domain: 'target.test', kind: 'watch' }, { domain: 'client.test', kind: 'hide' }],
    pages: [
      { people: [person('w', job('CIO', 'target', start))], metadata: { credits: 0.25 } },
      { people: [person('w', job('CIO', 'target', start)), person('c', job('CIO', 'client', start))], metadata: { credits: 0.25 } },
    ],
  });
  assert.equal((await scanMomentsForUser('user-1', 50)).creditsUsed, 0.5);
  const [watch, profile] = search.mock.calls.map((c) => c.arguments[0]);
  assert.deepEqual(watch.current_company_domains, [{ value: 'target.test', exact_match: true, exclude: false }]);
  assert.equal(watch.current_position_titles[0].value, 'CIO');
  assert.ok(!watch.person_locations && !watch.current_company_headcounts);
  assert.deepEqual(profile.current_company_domains, [{ value: 'client.test', exact_match: true, exclude: true }]);
  assert.ok(profile.person_locations && profile.current_company_headcounts);
  // Both searches share one budget, and a hidden firm is dropped even if it is returned.
  assert.equal(profile.limit, watch.limit - 1);
  assert.deepEqual(created.map((m) => m.person_id), ['w']);
});

test('the chosen period limits the search, and all move types are kept', async (t) => {
  const now = new Date();
  const { search, created } = setup(t, {
    setting: { window_days: 30, move_types: 'new_role' },
    pages: [{ people: [person('recent', job('CIO', 'a', daysAgo(20, now))), person('older', job('CIO', 'b', daysAgo(45, now)))], metadata: { credits: 0.5 } }],
  });
  await scanMomentsForUser('user-1');
  assert.equal(search.mock.calls[0].arguments[0].current_company_days_since_last_job_change[0].max, 30);
  assert.deepEqual(created.map((m) => [m.person_id, m.type]), [['recent', 'new_company']]);
});

test('a list of hidden firms alone never triggers a search', async (t) => {
  const { search } = setup(t, { pref: { ICP: {}, BP: {} }, firms: [{ domain: 'client.test', kind: 'hide' }] });
  assert.equal((await scanMomentsForUser('user-1')).reason, 'no_profile');
  assert.equal(search.mock.callCount(), 0);
});

test('the monthly cap limits the request size and then stops searches', async (t) => {
  let ctx = setup(t, { used: 24 });
  await scanMomentsForUser('user-1', 50);
  assert.equal(ctx.search.mock.calls[0].arguments[0].limit, 4);
  t.mock.restoreAll();
  ctx = setup(t, { used: 25 });
  assert.equal((await scanMomentsForUser('user-1')).reason, 'credit_cap');
  assert.equal(ctx.search.mock.callCount(), 0);
});

test('failures count credits only when the request may have been charged', async (t) => {
  setup(t, { pages: [{ status: 500, message: 'down' }] });
  assert.deepEqual(await scanMomentsForUser('user-1', 10),
    { status: 'failed', reason: 'provider_error', momentsFound: 0, peopleChecked: 0, creditsUsed: 0 });
  t.mock.restoreAll();
  setup(t, { pages: [new Error('timeout')] });
  assert.equal((await scanMomentsForUser('user-1', 10)).creditsUsed, 2.5);
});

test('overlapping scans for one organization are refused', async (t) => {
  const { search } = setup(t);
  t.mock.method(MomentRun, 'create', async () => { throw new UniqueConstraintError({}); });
  assert.equal((await scanMomentsForUser('user-1')).reason, 'already_running');
  assert.equal(search.mock.callCount(), 0);
});

test('the weekly job spends credits only on recently active users', async (t) => {
  const { search } = setup(t);
  t.mock.method(Organizations, 'findAll', async () => [{ organization_id: 'org-1' }]);
  t.mock.method(MomentRun, 'findOne', async () => null);
  const findUsers = t.mock.method(Users, 'findAll', async () => []);
  await runScheduledMomentScans();
  assert.equal(search.mock.callCount(), 0);

  const { where, order } = findUsers.mock.calls[0].arguments[0];
  assert.equal(where.organization_id, 'org-1');
  assert.equal(where.isBlocked, null);
  const age = Date.now() - where.lastSeen[Op.gte].getTime();
  assert.ok(Math.abs(age - 14 * 86400000) < 60000);
  assert.deepEqual(order, [['lastSeen', 'DESC']]);

  findUsers.mock.mockImplementation(async () => [{ id: 'user-1' }]);
  await runScheduledMomentScans();
  assert.equal(search.mock.callCount(), 1);
});

test('an invalid cap blocks spending', (t) => {
  t.after(() => { delete process.env.MOMENTS_MONTHLY_CREDIT_CAP; });
  for (const [value, expected] of [['', 25], ['0', 0], ['40', 40], ['lots', 0], ['-1', 0]]) {
    process.env.MOMENTS_MONTHLY_CREDIT_CAP = value;
    assert.equal(getMonthlyCreditCap(), expected);
  }
});

test('the API needs a login and the switch, and only admins can change the switch', async (t) => {
  // Both guards come before every Moments route.
  assert.deepEqual(momentsRoutes.stack.slice(0, 2).map((l) => l.handle), [userAuth, requireMomentsModule]);
  assert.ok(momentsRoutes.stack.slice(2).every((l) => l.route));
  const guard = adminRoutes.stack.findIndex((l) => l.handle === adminAuth);
  const toggle = adminRoutes.stack.findIndex((l) => l.route?.path === '/organizations/:organizationId/moments-module');
  assert.ok(guard >= 0 && toggle > guard);

  for (const enabled of [false, true]) {
    t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'org-1' }));
    t.mock.method(Organizations, 'findByPk', async () => ({ momentsModule: enabled }));
    const res = { status(code) { this.code = code; return this; }, json() { return this; } };
    let passed = false;
    await requireMomentsModule({ user: { id: 'user-1' } }, res, () => { passed = true; });
    assert.equal(passed, enabled);
    assert.equal(res.code, enabled ? undefined : 403);
    t.mock.restoreAll();
  }
  assert.equal(Organizations.getAttributes().momentsModule.defaultValue, false);
});

test('an admin start answers before the scan ends and is recorded as theirs', async (t) => {
  const { search, startRun, updates } = setup(t, {});
  let finish;
  search.mock.mockImplementation(() => new Promise((resolve, reject) => { finish = () => reject(new Error('provider down')); }));
  assert.deepEqual(await startScanInBackground('user-1', 10, 'admin-1'), { runId: 'run-1' });
  assert.deepEqual([startRun.mock.calls[0].arguments[0].trigger, startRun.mock.calls[0].arguments[0].started_by], ['admin', 'admin-1']);
  while (!finish) await new Promise(setImmediate);
  finish();
  while (updates.at(-1)?.status !== 'failed') await new Promise(setImmediate);
  assert.deepEqual([updates.at(-1).reason, updates.at(-1).error], ['provider_error', 'provider down']);
});

test('an admin start says why it was refused and rejects bad input', async (t) => {
  setup(t, { moments: false });
  const call = async (body) => {
    const response = { status(code) { this.code = code; return this; }, json(value) { this.body = value; return this; } };
    await startMomentRun({ body, user: { id: 'admin-1' } }, response);
    return response;
  };
  const userId = '22222222-2222-4222-8222-222222222222';
  assert.equal((await call({ userId, maxPeople: 10 })).code, 409);
  for (const body of [{}, { userId: 'x', maxPeople: 10 }, { userId, maxPeople: 0 }, { userId, maxPeople: 101 }, { userId, maxPeople: 1.5 }]) {
    assert.equal((await call(body)).code, 400);
  }
});
