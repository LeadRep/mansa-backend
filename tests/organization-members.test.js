'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { database } = require('../dist/configs/database/database');
const email = require('../dist/configs/email/emailConfig');
const { CustomerPref } = require('../dist/models/CustomerPref');
const Deals = require('../dist/models/Deals').default;
const { DealContact } = require('../dist/models/DealContacts');
const { DealContactNote } = require('../dist/models/DealContactNotes');
const FullenrichEnrichmentJob = require('../dist/models/FullenrichEnrichmentJob').default;
const Invitations = require('../dist/models/Invitations').default;
const { Leads } = require('../dist/models/Leads');
const Organizations = require('../dist/models/Organizations').default;
const Payment = require('../dist/models/Payments').default;
const SharedLeads = require('../dist/models/SharedLeads').default;
const UserLeadReveal = require('../dist/models/UserLeadReveal').default;
const Users = require('../dist/models/Users').default;
const { mergeStages } = require('../dist/utils/organizationMembership');
const { serializeLeadContactsForUser } = require('../dist/utils/revealedLeadContacts');
const { AcceptInvite } = require('../dist/controllers/invitations/AcceptInvite');
const { ValidateInvite } = require('../dist/controllers/invitations/ValidateInvite');
const { inviteUser } = require('../dist/controllers/organizationsControllers/inviteUser');
const { cancelInvitation, listInvitations } = require('../dist/controllers/organizationsControllers/organizationInvitations');
const { cancelOnboarding, listOnboardings, resendOnboarding, startOnboarding } = require('../dist/controllers/adminControllers/onboardings');
const OrganizationFeature = require('../dist/models/OrganizationFeature').default;
const { removeOrganizationMember } = require('../dist/controllers/organizationsControllers/removeOrganizationMember');
const { updateMemberRole } = require('../dist/controllers/organizationsControllers/updateMemberRole');

const call = async (handler, request) => {
  const response = { status(code) { this.code = code; return this; }, json(sent) { this.body = sent; return this; } };
  await handler({ params: {}, query: {}, body: {}, ...request }, response);
  return response;
};

test('stages only the other board has are added after the stage they followed', () => {
  const target = [{ id: 't1', name: 'New' }, { id: 't2', name: 'Closed Won' }];
  const { stages, targetIdBySourceId } = mergeStages(target, [
    { id: 's1', name: ' new ' }, { id: 's2', name: 'Demo' }, { id: 's3', name: 'CLOSED WON' },
  ]);
  assert.deepEqual(stages.map(({ name }) => name), ['New', 'Demo', 'Closed Won']);
  assert.deepEqual(stages.map(({ probability }) => probability), [33, 67, 100]);
  assert.deepEqual([...targetIdBySourceId.values()], ['t1', stages[1].id, 't2']);
  assert.equal(mergeStages(target, [{ id: 's1', name: 'New' }]).stages, target);
});

// These tests empty the tables, so they only run on a local database whose name ends in _test.
const canUseDatabase = process.env.ORGANIZATION_DB_TESTS === '1'
  && ['localhost', '127.0.0.1'].includes(process.env.DB_HOST) && /_test$/.test(process.env.DB_DATABASE || '');

describe('members and invitations', { skip: canUseDatabase ? false : 'needs ORGANIZATION_DB_TESTS=1 and a local *_test database' }, () => {
  const models = [Organizations, Users, CustomerPref, Deals, DealContact, DealContactNote, FullenrichEnrichmentJob, Invitations, Leads, OrganizationFeature, Payment, SharedLeads, UserLeadReveal];
  let org;
  let sent;

  const addUser = async (name, orgRole, extra = {}) => {
    const user = await Users.create({ id: randomUUID(), firstName: name, lastName: 'X', email: `${name}@example.org`, password: 'hash', orgRole, isVerified: true, organization_id: org.organization_id, ...extra });
    await CustomerPref.create({ id: randomUUID(), userId: user.id, ICP: {}, BP: {}, refreshLeads: 70, appSettings: { preferredLanguage: 'fr', integrations: { lemlist: { apiKey: 'secret' } } } });
    return user;
  };
  const addOrg = (name, plan = 'free') => Organizations.create({ organization_id: randomUUID(), name, plan });
  const as = (user, role) => ({ user: { id: user.id }, organization: { organization_id: org.organization_id, role } });
  const at = (params = {}) => ({ organization_id: org.organization_id, ...params });
  const invite = (user, body) => call(inviteUser, { ...as(user, 'admin'), params: at(), body });
  const tokenFor = async (address) => (await Invitations.findOne({ where: { email: address } })).token;
  const accept = (token, body = {}) => call(AcceptInvite, { body: { token, ...body } });
  const newPerson = { firstName: 'New', lastName: 'Person', password: 'long-enough' };

  before(async () => { for (const model of models) await model.sync(); });
  after(() => database.close());
  beforeEach(async (t) => {
    await database.query(`TRUNCATE ${models.map((model) => `"${model.getTableName()}"`).join(', ')} CASCADE`);
    sent = [];
    t.mock.method(email, 'sendEmail', async (to, subject, text) => { sent.push({ to, text }); });
    t.mock.method(require('../dist/controllers/leadsController/leadGenSelector'), 'runLeadGeneration', async () => null);
    org = await addOrg('Org', 'Team-Monthly');
  });

  test('removing a member hands over their work and hides nothing new, and they keep their account', async () => {
    const [admin, leaver, heir] = [await addUser('admin', 'admin'), await addUser('leaver', 'member'), await addUser('heir', 'member')];
    const [seen, hidden] = await Promise.all(['seen', 'hidden'].map((first_name) =>
      Leads.create({ first_name, email: `${first_name}@lead.org`, owner_id: leaver.id })));
    await FullenrichEnrichmentJob.create({ user_id: leaver.id, organization_id: org.organization_id, lead_ids: [seen.id, hidden.id], enrichment_id: 'e1', name: 'job' });
    await UserLeadReveal.create({ user_id: leaver.id, lead_id: seen.id });
    await SharedLeads.create({ token: 'a'.repeat(64), userId: leaver.id, leadIds: [seen.id, hidden.id], expiresAt: new Date() });
    await Payment.create({ id: randomUUID(), user_id: leaver.id, session_id: 's', status: 'paid', plan_type: 'Team-Monthly' });
    await invite(leaver, { email: 'pending@example.org' });
    const heirDeal = await Deals.create({ userId: heir.id, stages: [{ id: randomUUID(), name: 'New' }] });
    const deal = await Deals.create({ userId: leaver.id, stages: [{ id: randomUUID(), name: 'New' }, { id: randomUUID(), name: 'Demo' }] });
    const contact = (d, stage, owner, full_name, order_index = 0) => DealContact.create({ deal_id: d.id, stage_id: stage, owner_id: owner.id, full_name, order_index });
    await contact(heirDeal, heirDeal.stages[0].id, heir, 'Own');
    const moved = await contact(deal, deal.stages[0].id, leaver, 'Moved');
    const demo = await contact(deal, deal.stages[1].id, leaver, 'Demo');
    const orphan = await contact(deal, randomUUID(), leaver, 'Orphan');
    await DealContactNote.create({ deal_contact_id: moved.id, owner_id: leaver.id, comment: 'call back' });

    const remove = (user_id, handoverTo) => call(removeOrganizationMember, { ...as(admin, 'admin'), params: at({ user_id }), query: handoverTo ? { handoverTo } : {} });
    assert.equal((await remove(admin.id)).code, 400);
    assert.equal((await remove(randomUUID())).code, 404);
    assert.equal((await remove(leaver.id, leaver.id)).code, 400);
    assert.equal((await remove(leaver.id, randomUUID())).code, 400);
    assert.equal(await Leads.count({ where: { owner_id: leaver.id } }), 2);
    assert.equal((await remove(leaver.id, heir.id)).code, 200);

    const leads = await Leads.findAll({ where: { owner_id: heir.id }, order: [['first_name', 'DESC']] });
    assert.deepEqual((await serializeLeadContactsForUser(heir.id, leads)).map((lead) => lead.email), ['seen@lead.org', null]);
    for (const [model, key] of [[SharedLeads, 'userId'], [Payment, 'user_id'], [DealContactNote, 'owner_id'], [FullenrichEnrichmentJob, 'user_id'], [Invitations, 'inviter_id']]) {
      assert.deepEqual((await model.findAll()).map((row) => row[key]), [heir.id], model.name);
    }
    await heirDeal.reload();
    assert.deepEqual(heirDeal.stages.map(({ name }) => name), ['New', 'Demo']);
    for (const row of [moved, demo, orphan]) await row.reload();
    assert.deepEqual([moved, demo, orphan].map((c) => [c.owner_id, c.deal_id, c.stage_id]), [0, 1, 0].map((i) => [heir.id, heirDeal.id, heirDeal.stages[i].id]));
    assert.equal(moved.order_index, 1);

    await leaver.reload({ include: ['organization'] });
    assert.notEqual(leaver.organization_id, org.organization_id);
    assert.deepEqual([leaver.orgRole, leaver.organization.plan, leaver.organization.name], ['owner', 'free', 'leaver X']);
    const pref = await CustomerPref.findOne({ where: { userId: leaver.id } });
    assert.deepEqual([pref.refreshLeads, pref.appSettings.integrations.lemlist.apiKey], [0, 'secret']);

    // Removed by mistake: a new invitation brings them back into their account.
    assert.equal((await invite(admin, { email: 'leaver@example.org' })).code, 200);
    const token = await tokenFor('leaver@example.org');
    assert.equal((await call(ValidateInvite, { query: { token } })).body.data.invitationPayload.hasAccount, true);
    assert.equal((await accept(token)).code, 200);
    await Promise.all([leaver.reload(), pref.reload()]);
    assert.deepEqual([leaver.organization_id, leaver.orgRole, leaver.password, pref.refreshLeads], [org.organization_id, 'member', 'hash', 1600]);
  });

  test('the owner cannot be removed, and only the owner passes ownership on', async () => {
    const [owner, admin] = [await addUser('owner', 'owner'), await addUser('admin', 'admin')];
    const other = await addUser('other', 'member');
    assert.equal((await call(removeOrganizationMember, { ...as(admin, 'admin'), params: at({ user_id: owner.id }) })).code, 403);
    const promote = (user, role) => call(updateMemberRole, { ...as(user, role), params: at({ user_id: other.id }), body: { role: 'owner' } });
    assert.equal((await promote(admin, 'admin')).code, 403);
    assert.equal((await promote(owner, 'owner')).code, 200);
    await Promise.all([owner.reload(), other.reload()]);
    assert.deepEqual([owner.orgRole, other.orgRole], ['admin', 'owner']);
    // The former owner's role was read before the change. Nothing may be saved.
    assert.equal((await call(updateMemberRole, { ...as(owner, 'owner'), params: at({ user_id: admin.id }), body: { role: 'owner' } })).code, 500);
    await admin.reload();
    assert.equal(admin.orgRole, 'admin');
  });

  test('a link works once, until it is renewed, cancelled or expired', async () => {
    const admin = await addUser('admin', 'admin');
    const age = () => database.query(`UPDATE "Invitations" SET "updatedAt" = now() - interval '2 minutes'`);
    const list = async () => (await call(listInvitations, { params: at() })).body.data.invitations;

    assert.equal((await invite(admin, { email: 'not-an-email' })).code, 400);
    assert.equal((await invite(admin, { email: ' New@Example.org ', role: 'admin' })).code, 200);
    const first = await tokenFor('new@example.org');
    assert.ok(sent[0].to === 'new@example.org' && sent[0].text.includes(first) && sent[0].text.includes('14'));
    assert.deepEqual((await invite(admin, { email: 'new@example.org' })).body.data, { reason: 'too_soon' });
    await age();
    assert.equal((await invite(admin, { email: 'new@example.org' })).code, 200);
    const second = await tokenFor('new@example.org');
    assert.equal((await accept(first, newPerson)).code, 404);

    const [listed] = await list();
    assert.deepEqual(Object.keys(listed.get()).sort(), ['email', 'expiryAt', 'invitation_id', 'role']);
    const cancel = (organization_id) => call(cancelInvitation, { params: { organization_id, invitation_id: listed.invitation_id } });
    assert.equal((await cancel(randomUUID())).code, 404);
    assert.equal((await cancel(org.organization_id)).code, 200);
    assert.equal((await accept(second, newPerson)).code, 404);
    assert.deepEqual(await list(), []);

    assert.equal((await invite(admin, { email: 'new@example.org' })).code, 200);
    const third = await tokenFor('new@example.org');
    await Invitations.update({ expiryAt: new Date(Date.now() - 1000) }, { where: {} });
    assert.equal((await call(ValidateInvite, { query: { token: third } })).code, 404);
    assert.equal((await accept(third, newPerson)).code, 404);
    assert.equal((await list()).length, 1);

    await Invitations.update({ expiryAt: new Date(Date.now() + 60000) }, { where: {} });
    assert.equal((await accept(third)).code, 400);
    const codes = (await Promise.all([accept(third, newPerson), accept(third, newPerson)])).map(({ code }) => code);
    assert.equal(codes.filter((code) => code === 200).length, 1);
    const joined = await Users.findOne({ where: { email: 'new@example.org' } });
    const pref = await CustomerPref.findOne({ where: { userId: joined.id } });
    // The inviter's language is copied, their connected accounts are not.
    assert.deepEqual([joined.organization_id, pref.refreshLeads, pref.appSettings], [org.organization_id, 1600, { preferredLanguage: 'fr' }]);
    assert.deepEqual((await invite(admin, { email: 'new@example.org' })).body.data, { reason: 'member' });
  });

  test('accounts that could be hijacked, or would leave something behind, cannot be moved', async () => {
    const admin = await addUser('admin', 'admin');
    const elsewhere = async (name, plan, extra) => addUser(name, 'owner', { organization_id: (await addOrg(name, plan)).organization_id, ...extra });
    await elsewhere('unconfirmed', 'free', { isVerified: false });
    await elsewhere('paying', 'Growth-Monthly');
    const lead = await elsewhere('team', 'free');
    await addUser('teammate', 'member', { organization_id: lead.organization_id });
    for (const name of ['unconfirmed', 'paying', 'team']) {
      assert.deepEqual((await invite(admin, { email: `${name}@example.org` })).body.data, { reason: 'has_account' }, name);
    }
    // Registered after the invitation was sent.
    await invite(admin, { email: 'late@example.org' });
    await elsewhere('late', 'free', { isVerified: false });
    assert.equal((await accept(await tokenFor('late@example.org'), newPerson)).code, 409);
    assert.equal(await Users.count({ where: { organization_id: org.organization_id } }), 1);
  });

  describe('onboarding a customer', () => {
    const ICP = { industry: 'Banking', company_size: ['11-50'] };
    const BP = { role: 'CFO' };
    const contact = { companyName: ' Acme ', firstName: 'Ann', lastName: 'Lee', email: ' Ann@Acme.org ', language: 'fr', features: ['fullenrich'], ICP, BP };
    const leadRep = (extra) => addUser('leadrep', 'owner', { role: 'admin', ...extra });
    const start = (admin, body = {}) => call(startOnboarding, { user: { id: admin.id }, body: { ...contact, ...body } });
    const list = async () => (await call(listOnboardings, {})).body.data.onboardings;
    const generated = () => require('../dist/controllers/leadsController/leadGenSelector').runLeadGeneration.mock.callCount();

    test('creates the organization, invites its owner and shows when they join', async () => {
      const admin = await leadRep();
      await CustomerPref.update({ ICP: { industry: 'Internal' } }, { where: { userId: admin.id } });
      const started = await start(admin);
      assert.deepEqual([started.code, started.body.data.invited, started.body.data.problems], [201, 1, []]);
      const { organization_id } = started.body.data;
      const customer = await Organizations.findByPk(organization_id);
      assert.deepEqual([customer.name, customer.plan, customer.defaultTargeting], ['Acme', 'free', { ICP, BP }]);
      const features = await OrganizationFeature.findAll({ where: { organization_id, enabled: true } });
      assert.deepEqual(features.map(({ feature }) => feature), ['fullenrich']);
      assert.ok(sent[0].to === 'ann@acme.org' && sent[0].text.startsWith('Bonjour'));

      const [listed] = await list();
      const [pending] = listed.people;
      assert.deepEqual([listed.company, listed.hasIcp, listed.people.length], ['Acme', true, 1]);
      assert.deepEqual([pending.email, pending.name, pending.role, pending.status, pending.userId], ['ann@acme.org', 'Ann Lee', 'owner', 'pending', null]);
      assert.ok(!JSON.stringify(listed).includes(await tokenFor('ann@acme.org')));
      assert.equal((await start(admin)).code, 409);
      assert.equal(await Organizations.count({ where: { name: 'Acme' } }), 1);

      assert.equal((await accept(await tokenFor('ann@acme.org'), newPerson)).code, 200);
      const owner = await Users.findOne({ where: { email: 'ann@acme.org' } });
      const pref = await CustomerPref.findOne({ where: { userId: owner.id } });
      assert.deepEqual([owner.organization_id, owner.orgRole, owner.role], [organization_id, 'owner', 'user']);
      assert.deepEqual([pref.ICP, pref.BP, pref.refreshLeads, pref.appSettings], [ICP, BP, 10, { preferredLanguage: 'fr' }]);
      assert.equal(generated(), 1);
      const [accepted] = (await list())[0].people;
      assert.deepEqual([accepted.status, accepted.userId], ['accepted', owner.id]);
      for (const action of [resendOnboarding, cancelOnboarding]) {
        assert.equal((await call(action, { user: { id: admin.id }, params: { id: accepted.id } })).code, 404);
      }
    });

    test('colleagues join with their role, the default ICP and a first search', async () => {
      const admin = await leadRep();
      await addUser('taken', 'member');
      const started = await start(admin, { colleagues: [
        { email: ' Bob@Acme.org ', role: 'admin' },
        { email: 'taken@example.org', role: 'member' },
        { email: 'cat@acme.org', role: 'member' },
      ] });
      assert.deepEqual([started.code, started.body.data.invited, started.body.data.problems.map((problem) => problem.email)], [201, 3, ['taken@example.org']]);
      const people = async () => (await list())[0].people;
      assert.deepEqual((await people()).map(({ email: address, role }) => [address, role]).sort(),
        [['ann@acme.org', 'owner'], ['bob@acme.org', 'admin'], ['cat@acme.org', 'member']]);

      // Sending it again keeps the role.
      const cat = (await people()).find((person) => person.email === 'cat@acme.org');
      assert.equal((await call(resendOnboarding, { user: { id: admin.id }, params: { id: cat.id } })).code, 200);
      await Organizations.update({ plan: 'Team-Monthly' }, { where: { name: 'Acme' } });

      const { organization_id } = started.body.data;
      for (const [address, role, searches] of [['ann', 'owner', 1], ['cat', 'member', 2], ['bob', 'admin', 3]]) {
        assert.equal((await accept(await tokenFor(`${address}@acme.org`), newPerson)).code, 200);
        const joined = await Users.findOne({ where: { email: `${address}@acme.org` } });
        const pref = await CustomerPref.findOne({ where: { userId: joined.id } });
        assert.deepEqual([joined.organization_id, joined.orgRole, pref.ICP, pref.refreshLeads], [organization_id, role, ICP, 1600]);
        assert.equal(generated(), searches, address);
      }
    });

    test('an expired or cancelled invitation can be sent again, and a failed email is reported', async (t) => {
      const admin = await leadRep();
      t.mock.method(email, 'sendEmail', async () => { throw new Error('mail server down'); });
      const started = await start(admin);
      assert.deepEqual([started.code, started.body.data.problems], [201, [{ email: 'ann@acme.org', message: 'The email failed. Use Resend below.' }]]);
      t.mock.method(email, 'sendEmail', async (to, subject, text) => { sent.push({ to, text }); });
      const [{ id }] = (await list())[0].people;
      const act = (action) => call(action, { user: { id: admin.id }, params: { id } });
      const statusIs = async (expected) => assert.equal((await list())[0].people[0].status, expected);

      await Invitations.update({ expiryAt: new Date(Date.now() - 1000) }, { where: {} });
      await statusIs('expired');
      assert.equal((await act(resendOnboarding)).body.data.emailSent, true);
      await statusIs('pending');
      assert.ok(sent[0].text.startsWith('Bonjour'));
      assert.equal((await act(cancelOnboarding)).code, 200);
      await statusIs('cancelled');
      assert.equal((await accept(await tokenFor('ann@acme.org'), newPerson)).code, 404);
      assert.equal((await act(resendOnboarding)).code, 200);
      assert.equal((await accept(await tokenFor('ann@acme.org'), newPerson)).code, 200);
      assert.equal((await CustomerPref.findOne({ order: [['createdAt', 'DESC']] })).refreshLeads, 10);
    });

    test('invalid requests and accounts that cannot move create nothing', async () => {
      const admin = await leadRep();
      await addUser('taken', 'member');
      const organizations = await Organizations.count();
      const bad = [{ companyName: ' ' }, { firstName: '' }, { email: 'nope' }, { language: 'de' }, { features: ['unknown'] }, { features: undefined }, { ICP: [] }, { ICP: { fullenrich_company_types: ['x'] } },
        ...[{ email: 'x', role: 'member' }, { email: 'a@acme.org', role: 'owner' }, { email: 'ANN@acme.org', role: 'member' }].map((colleague) => ({ colleagues: [colleague] })),
        { colleagues: Array.from({ length: 21 }, (_, i) => ({ email: `p${i}@acme.org`, role: 'member' })) }];
      for (const body of bad) assert.equal((await start(admin, body)).code, 400, JSON.stringify(body));
      assert.equal((await start(admin, { email: 'taken@example.org' })).code, 409);
      assert.equal(await Organizations.count(), organizations);
    });

    test('the ICP is only kept where a feature uses it, and never replaces their own', async () => {
      const admin = await leadRep();
      const plain = await start(admin, { features: ['institutional_leads'] });
      assert.equal((await Organizations.findByPk(plain.body.data.organization_id)).defaultTargeting, null);
      assert.equal((await accept(await tokenFor('ann@acme.org'), newPerson)).code, 200);
      const ann = await Users.findOne({ where: { email: 'ann@acme.org' } });
      assert.deepEqual((await CustomerPref.findOne({ where: { userId: ann.id } })).ICP, {});
      assert.equal(generated(), 0);

      for (const [name, own] of [['blank', {}], ['set', { industry: 'Retail' }]]) {
        const account = await addUser(name, 'owner', { organization_id: (await addOrg(name)).organization_id });
        await CustomerPref.update({ ICP: own }, { where: { userId: account.id } });
        assert.equal((await start(admin, { email: account.email })).code, 201);
        assert.equal((await accept(await tokenFor(account.email))).code, 200);
        await account.reload();
        assert.equal(account.orgRole, 'owner');
        assert.deepEqual((await CustomerPref.findOne({ where: { userId: account.id } })).ICP, name === 'blank' ? ICP : own);
      }
    });
  });

  test('an organization can send 50 invitations a day', async () => {
    const admin = await addUser('admin', 'admin');
    await Invitations.bulkCreate(Array.from({ length: 50 }, (_, i) => ({ organization_id: org.organization_id, email: `p${i}@example.org`, inviter_id: admin.id, token: `t${i}` })));
    assert.deepEqual((await invite(admin, { email: 'one-more@example.org' })).body.data, { reason: 'daily_limit' });
    assert.equal(sent.length, 0);
  });
});
