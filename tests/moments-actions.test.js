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
const MomentFirm = require('../dist/models/MomentFirm').default;
const { parseFirms, toDomain } = require('../dist/utils/services/moments/firms');
const { addMomentFirms } = require('../dist/controllers/momentsControllers/momentFirms');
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
const sender = (t, pref = { ICP: {}, BP: {} }, offer = null) => {
  t.mock.method(Users, 'findByPk', async () => ({ firstName: 'Sam', lastName: 'Seller', companyName: 'Acme', organization_id: 'org-1' }));
  t.mock.method(CustomerPref, 'findOne', async () => pref);
  t.mock.method(MomentSetting, 'findByPk', async () => (offer ? { offer } : null));
};

test('a draft uses only facts about the move and the language of the user', async (t) => {
  sender(t, { ICP: {}, BP: {}, appSettings: { preferredLanguage: 'fr' } });
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { subject: ' Hi ', body: ' Hello ' } }));
  assert.deepEqual(await generateMomentDraft(moment()), { subject: 'Hi', body: 'Hello' });
  const [system, user] = ai.mock.calls[0].arguments[0].messages;
  assert.match(system.content, /French/);
  const facts = JSON.parse(user.content);
  assert.equal(facts.recipient.previous_company, 'Old Firm');
  // The user's target profile must not be presented as facts about the recipient.
  assert.deepEqual(Object.keys(facts), ['recipient', 'sender']);
  assert.deepEqual(facts.sender, { name: 'Sam Seller', company: 'Acme' });
  assert.match(system.content, /You do not know what the sender offers/);
});

test('the offer is passed to the AI in the user\'s words, with a rule against adding claims', async (t) => {
  sender(t, undefined, ' Bond funds ');
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { subject: 's', body: 'b' } }));
  await generateMomentDraft(moment());
  const [system, user] = ai.mock.calls[0].arguments[0].messages;
  assert.equal(JSON.parse(user.content).sender.offer, 'Bond funds');
  assert.match(system.content, /using only sender\.offer/);
  assert.doesNotMatch(system.content, /Bond funds|You do not know/);
});

test('a finished draft is replaced only when a rewrite is requested', async (t) => {
  sender(t);
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { subject: 's', body: 'b' } }));
  t.mock.method(Moment, 'findOne', async () => moment({ draft_body: 'edited' }));
  const update = t.mock.method(Moment, 'update', async () => [1]);
  await call(actions.draftMoment);
  await call(actions.draftMoment, { rewrite: 'yes' });
  assert.equal(ai.mock.callCount(), 0);
  assert.equal((await call(actions.draftMoment, { rewrite: true })).code, 200);
  // Saved only over the text it was asked to replace.
  assert.equal(update.mock.calls[0].arguments[1].where.draft_body, 'edited');
});

test('settings are saved one at a time and checked', async (t) => {
  const update = t.mock.fn(async () => {});
  t.mock.method(MomentSetting, 'findOrCreate', async () => [{ weekly_email: true, offer: null, update }]);
  for (const body of [{}, { offer: 5 }, { offer: 'x'.repeat(1001) }, { window_days: 45 }, { window_days: '30' }, { move_types: 'left' }]) {
    assert.equal((await call(actions.updateMomentSettings, body)).code, 400);
  }
  await call(actions.updateMomentSettings, { offer: ' Bonds ' });
  await call(actions.updateMomentSettings, { offer: '  ' });
  await call(actions.updateMomentSettings, { weekly_email: false });
  await call(actions.updateMomentSettings, { window_days: 30, move_types: 'new_company' });
  assert.deepEqual(update.mock.calls.map((c) => c.arguments[0]), [{ offer: 'Bonds' }, { offer: null }, { weekly_email: false }, { window_days: 30, move_types: 'new_company' }]);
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
  t.mock.method(MomentFirm, 'findAll', async () => []);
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
    t.mock.method(MomentFirm, 'findAll', async () => []);
    t.mock.method(MomentSetting, 'findByPk', async () => null);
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

test('web addresses are recognized and everything else is refused', () => {
  for (const [input, expected] of [
    ['https://www.Allianz.com/en?x=1', 'allianz.com'], ['allianz.co.uk', 'allianz.co.uk'],
    ['müller.de', 'xn--mller-kva.de'], ['Allianz', null], ['a@allianz.com', null], ['10.0.0.1', null],
    ['Dr. Oetker', null], ["x.com' OR 1=1", null], ['', null],
  ]) assert.equal(toDomain(input), expected, input);
});

test('pasted lists keep names and report lines without a web address', () => {
  assert.deepEqual(parseFirms('Allianz SE, allianz.com\r\nBMW\n"Siemens"\thttps://siemens.com\n\na.com; b.com\nallianz.com'), {
    firms: [
      { domain: 'allianz.com', name: 'Allianz SE' }, { domain: 'siemens.com', name: 'Siemens' },
      { domain: 'a.com', name: null }, { domain: 'b.com', name: null },
    ],
    invalid: ['BMW'],
  });
});

test('firm lists reject bad input and stop at their limit', async (t) => {
  t.mock.method(MomentFirm, 'findAll', async () => Array.from({ length: 100 }, (_, i) => ({ domain: `f${i}.com`, kind: 'watch' })));
  const save = t.mock.method(MomentFirm, 'bulkCreate', async () => []);
  assert.equal((await call(addMomentFirms, { kind: 'other', text: 'a.com' })).code, 400);
  assert.equal((await call(addMomentFirms, { kind: 'watch', text: ' ' })).code, 400);
  assert.equal((await call(addMomentFirms, { kind: 'watch', text: 'new.com' })).code, 422);
  assert.equal(save.mock.callCount(), 0);
});

test('the brief marks moves at watched firms', () => {
  const brief = buildBrief('Sam', [moment({ company_domain: 'a.com' }), moment({ company_domain: 'b.com' })], 'en', 'x', ['a.com']);
  assert.equal(brief.text.split('On your watchlist').length, 2);
});
