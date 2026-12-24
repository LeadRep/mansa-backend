'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const mails = [];
nodemailer.createTransport = () => ({ sendMail: async (mail) => { mails.push(mail); return {}; } });

const Users = require('../dist/models/Users').default;
const { CustomerPref } = require('../dist/models/CustomerPref');
const Moment = require('../dist/models/Moment').default;
const MomentSetting = require('../dist/models/MomentSetting').default;
const { aiService } = require('../dist/utils/http/services/aiService');
const { generateMomentDraft, draftNewestMoments, splitName } = require('../dist/utils/services/moments/draftMessage');
const { buildBrief, sendBriefToUser } = require('../dist/utils/services/moments/weeklyBrief');
const actions = require('../dist/controllers/momentsControllers/momentActions');

const ID = '11111111-1111-4111-8111-111111111111';
const moment = (extra = {}) => ({
  id: ID, user_id: 'user-1', full_name: 'Ada Example', title: 'Head', company_name: 'New Firm',
  previous_title: 'Analyst', previous_company_name: 'Old Firm', type: 'new_company',
  started_on: '2026-12-01', status: 'new', draft_body: null,
  get() { return { ...this, organization_id: 'org-1' }; }, reload: async () => {}, ...extra,
});
const response = () => ({
  status(code) { this.code = code; return this; },
  json(body) { this.body = body; return this; },
});
const call = async (handler, body, params = { id: ID }) => {
  const res = response();
  await handler({ params, body, user: { id: 'user-1' } }, res);
  return res;
};
const sender = (t, pref = { ICP: {}, BP: {} }) => {
  t.mock.method(Users, 'findByPk', async () => ({ firstName: 'Sam', lastName: 'Seller', companyName: 'Acme', organization_id: 'org-1' }));
  t.mock.method(CustomerPref, 'findOne', async () => pref);
};

test('a draft uses only facts about the move and the language of the user', async (t) => {
  sender(t, { ICP: {}, BP: {}, appSettings: { preferredLanguage: 'fr' } });
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { subject: ' Hi ', body: ' Hello ' } }));
  assert.deepEqual(await generateMomentDraft(moment()), { subject: 'Hi', body: 'Hello' });
  const [system, user] = ai.mock.calls[0].arguments[0].messages;
  assert.match(system.content, /French/);
  const facts = JSON.parse(user.content);
  assert.equal(facts.recipient.previous_company, 'Old Firm');
  assert.deepEqual(facts.sender, { name: 'Sam Seller', company: 'Acme' });
});

test('an unusable AI answer is an error, never a generic message', async (t) => {
  sender(t);
  t.mock.method(aiService, 'request', async () => ({ data: { subject: 'Only a subject' } }));
  await assert.rejects(generateMomentDraft(moment()), /empty draft/);
  t.mock.method(Moment, 'findOne', async () => moment());
  const update = t.mock.method(Moment, 'update', async () => [1]);
  assert.equal((await call(actions.draftMoment)).code, 502);
  assert.equal(update.mock.callCount(), 0);
});

test('drafting in advance skips finished drafts and survives a failure', async (t) => {
  sender(t);
  t.mock.method(Moment, 'findAll', async () => [moment({ draft_body: 'done' }), moment(), moment()]);
  let n = 0;
  t.mock.method(aiService, 'request', async () => {
    if (++n === 1) throw new Error('down');
    return { data: { subject: 's', body: 'b' } };
  });
  const update = t.mock.method(Moment, 'update', async () => [1]);
  await draftNewestMoments('user-1');
  assert.equal(n, 2);
  assert.equal(update.mock.callCount(), 1);
});

test('actions reach only the user\'s own moves and reject bad input', async (t) => {
  const find = t.mock.method(Moment, 'findOne', async () => null);
  assert.equal((await call(actions.skipMoment, { reason: 'not_now' })).code, 404);
  assert.deepEqual(find.mock.calls[0].arguments[0].where, { id: ID, user_id: 'user-1' });
  assert.equal((await call(actions.skipMoment, {}, { id: 'not-an-id' })).code, 404);
  assert.equal(find.mock.callCount(), 1);

  find.mock.mockImplementation(async () => moment());
  assert.equal((await call(actions.skipMoment, { reason: 'other' })).code, 400);
  for (const body of [undefined, { subject: 'x' }, { subject: 'x', body: 'y'.repeat(5001) }]) {
    assert.equal((await call(actions.approveMoment, body)).code, 400);
    assert.equal((await call(actions.saveMomentDraft, body)).code, 400);
  }
  assert.equal((await call(actions.updateMomentSettings, { weekly_email: 'no' })).code, 400);
});

test('the brief escapes names, counts honestly and follows the language', () => {
  const list = Array.from({ length: 6 }, (_, i) => moment({ full_name: `<b>P${i}</b>`, draft_body: i ? null : 'x' }));
  const brief = buildBrief('Sam', list, 'en', 'https://app.example/moments');
  assert.equal(brief.subject, '6 new job moves to review');
  assert.ok(!brief.html.includes('<b>P') && brief.html.includes('&lt;b&gt;P0'));
  assert.ok(brief.html.includes('and 1 more') && !brief.html.includes('P5'));
  assert.equal(brief.html.split('Message drafted').length, 2);
  assert.equal(buildBrief('Sam', [moment()], 'fr', 'x').subject, '1 nouveau mouvement à examiner');
});

test('no email when it is off, nothing is new, or another server already sent it', async (t) => {
  const user = { id: 'user-1', email: 'sam@example.org', firstName: 'Sam' };
  const run = async ({ on = true, moments = [moment()], claimed = 1 }) => {
    t.mock.method(MomentSetting, 'findOrCreate', async () => [{ weekly_email: on }]);
    t.mock.method(MomentSetting, 'update', async () => [claimed]);
    t.mock.method(Moment, 'findAll', async () => moments);
    t.mock.method(CustomerPref, 'findOne', async () => null);
    mails.length = 0;
    return [await sendBriefToUser(user, 'https://app.example'), mails.length];
  };
  assert.deepEqual(await run({ on: false }), [false, 0]);
  assert.deepEqual(await run({ moments: [] }), [false, 0]);
  assert.deepEqual(await run({ claimed: 0 }), [false, 0]);
  assert.deepEqual(await run({}), [true, 1]);
  assert.ok(mails[0].text.includes('https://app.example/moments'));
});

test('names are split for the pipeline', () => {
  assert.deepEqual(splitName(' Ada  van Example '), { first_name: 'Ada', last_name: 'van Example' });
  assert.deepEqual(splitName('Ada'), { first_name: 'Ada', last_name: '' });
});
