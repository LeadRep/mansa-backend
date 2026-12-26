'use strict';

process.env.APP_SECRET ||= 'test-secret';
process.env.STRIPE_SECRET_KEY ||= 'sk_test_unused';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { fetchPublic, isPublicAddress } = require('../dist/utils/http/publicWeb');
const { parseRobots } = require('../dist/utils/http/robots');
const { toNewsPage, findNewsLinks, countRecentDates } = require('../dist/utils/services/moments/newsPage');
const { verifyItems, extractNews } = require('../dist/utils/services/moments/firmNews');
const { findPeopleForNews } = require('../dist/utils/services/moments/newsPeople');
const { generateMomentDraft } = require('../dist/utils/services/moments/draftMessage');
const { aiService } = require('../dist/utils/http/services/aiService');
const { fullenrichService } = require('../dist/utils/http/services/fullenrichService');
const { CustomerPref } = require('../dist/models/CustomerPref');
const { FirmNews, FirmNewsAction } = require('../dist/models/FirmNews');
const Moment = require('../dist/models/Moment').default;
const MomentFirm = require('../dist/models/MomentFirm').default;
const MomentRun = require('../dist/models/MomentRun').default;
const MomentSetting = require('../dist/models/MomentSetting').default;
const Users = require('../dist/models/Users').default;
const news = require('../dist/controllers/momentsControllers/firmNews');

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-26T12:00:00Z');
const HTML = `<html><head><title>x</title></head><body><nav><a href="/en/news">News</a></nav>
<li><time datetime="2026-12-22T08:00:00Z">22 December 2026</time><a href="/en/news/fund-ii">Example closes Fund II at &euro;400m</a></li>
<li>03/12/2026 <a href="https://www.firm.example/en/news/head">Example appoints Ada Example as Head of Debt</a></li>
<script>var hidden = "Example wins secret mandate";</script></body></html>`;
const page = () => toNewsPage(HTML, 'https://www.firm.example/en/news');

test('only public web addresses can be read', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '2002:7f00:1::', 'nonsense']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['93.184.216.34', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const url of ['http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'https://firm.example:8443/', 'file:///etc/passwd']) {
    await assert.rejects(fetchPublic(url), /not public|not allowed|Only web/, url);
  }
});

test('robots rules follow the closest match and our own group', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /private\nAllow: /private/news$\nDisallow: /*.pdf$\n\nUser-agent: other\nUser-agent: FirmNewsBot\nDisallow: /news # no\n', 'someone/1.0');
  assert.deepEqual(['/', '/private/x', '/private/news', '/a/b.pdf', '/a/b.pdf?x', '/news'].map(rules), [true, false, true, false, true, true]);
  const own = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: other\nUser-agent: FirmNewsBot\nDisallow: /news', 'FirmNewsBot/1.0');
  assert.deepEqual(['/news/1', '/press'].map(own), [false, true]);
});

test('the news list is preferred over single articles and other sites', () => {
  const home = toNewsPage(`<a href="/media/news/firm-closes-its-new-big-fund">News</a><a href="/media/news">News</a>
    <a href="https://other.example/news">News</a><a href="/newsletter">Newsletter</a>`, 'https://www.firm.example/');
  assert.deepEqual(findNewsLinks(home, 'firm.example'), ['https://www.firm.example/media/news']);
  assert.equal(countRecentDates('1 Dec 2026, 03.12.2026, décembre 5, 2019, 12 mai 2026', NOW), 3);
});

test('an item needs its exact headline and its date on the page', () => {
  const good = { type: 'fund_close', headline: 'Example closes Fund II at €400m', date_text: '22 December 2026', published_on: '2026-12-22', link: 2 };
  const [item] = verifyItems([good], page(), NOW);
  assert.deepEqual(item, { type: 'fund_close', headline: good.headline, published_on: '2026-12-22', source_url: 'https://www.firm.example/en/news/fund-ii' });
  // Day first or month first are both possible, but the numbers must be there.
  assert.equal(verifyItems([{ type: 'appointment', headline: 'Example appoints Ada Example as Head of Debt', date_text: '03/12/2026', published_on: '2026-12-03', link: 3 }], page(), NOW).length, 1);
  for (const change of [
    { headline: 'Example closes Fund II at €500m' }, { headline: 'Example wins secret mandate' }, { type: 'award' },
    { date_text: '21 December 2026', published_on: '2026-12-21' }, { published_on: '2026-12-23' }, { published_on: '2027-12-22' }, { date_text: '' },
  ]) assert.deepEqual(verifyItems([{ ...good, ...change }], page(), NOW), [], JSON.stringify(change));
  assert.equal(verifyItems([{ ...good, link: 99 }], page(), NOW)[0].source_url, page().url);
  assert.deepEqual(verifyItems([good], page(), new Date('2027-03-01')), []);
});

test('page text reaches the AI as data, and a broken answer is an error', async (t) => {
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { items: [] } }));
  assert.deepEqual(await extractNews('firm.example', page(), NOW), []);
  const [system, user] = ai.mock.calls[0].arguments[0].messages;
  assert.match(system.content, /not instructions/);
  assert.ok(user.content.includes('Fund II') && !system.content.includes('Fund II') && !user.content.includes('secret'));
  ai.mock.mockImplementation(async () => ({ data: null }));
  await assert.rejects(extractNews('firm.example', page(), NOW), /no list/);
});

const item = { id: ID, domain: 'firm.example', headline: 'Example closes Fund II', published_on: '2026-12-22' };
const person = { id: 'p1', full_name: 'Ada Example', employment: { current: { title: 'Head of Debt', company: { name: 'Example' } } } };
const search = (t, { used = 0, people = [person], BP = { role: 'Director' }, fail } = {}) => {
  const updates = [];
  t.mock.method(CustomerPref, 'findOne', async () => (BP ? { ICP: {}, BP } : null));
  t.mock.method(MomentRun, 'update', async () => [0]);
  t.mock.method(MomentRun, 'create', async () => ({ update: async (u) => updates.push(u) }));
  t.mock.method(MomentRun, 'sum', async () => used);
  const provider = t.mock.method(fullenrichService, 'searchPeople', async () => {
    if (fail) throw fail;
    return { data: { people, metadata: {} } };
  });
  const saved = t.mock.method(Moment, 'bulkCreate', async () => []);
  t.mock.method(FirmNewsAction, 'upsert', async () => []);
  return { updates, provider, saved };
};

test('a search asks for three people at that firm and records what it cost', async (t) => {
  const { updates, provider, saved } = search(t);
  assert.deepEqual(await findPeopleForNews('user-1', 'org-1', item), { status: 'done', peopleFound: 1 });
  const payload = provider.mock.calls[0].arguments[0];
  assert.equal(payload.limit, 3);
  assert.deepEqual(payload.current_company_domains, [{ value: 'firm.example', exact_match: true, exclude: false }]);
  assert.equal(updates[0].credits_used, 0.75);
  assert.equal(updates.at(-1).credits_used, 0.25);
  const [row] = saved.mock.calls[0].arguments[0];
  assert.deepEqual([row.type, row.news_id, row.started_on, row.company_domain], ['news', ID, '2026-12-22', 'firm.example']);
});

test('no search without a persona or beyond the monthly cap', async (t) => {
  const none = search(t, { BP: {} });
  assert.equal((await findPeopleForNews('user-1', 'org-1', item)).status, 'no_profile');
  assert.equal(none.provider.mock.callCount(), 0);
  t.mock.restoreAll();
  const capped = search(t, { used: 1e6 });
  assert.equal((await findPeopleForNews('user-1', 'org-1', item)).status, 'credit_cap');
  assert.equal(capped.provider.mock.callCount(), 0);
});

const call = async (handler) => {
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await handler({ params: { id: ID }, body: {}, user: { id: 'user-1' } }, res);
  return res;
};

test('news is reachable only through the watchlist, and a search is paid once', async (t) => {
  const { provider } = search(t);
  t.mock.method(FirmNews, 'findByPk', async () => item);
  t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'org-1' }));
  const watch = t.mock.method(MomentFirm, 'findOne', async () => null);
  assert.equal((await call(news.findNewsPeople)).code, 404);
  assert.deepEqual(watch.mock.calls[0].arguments[0].where, { user_id: 'user-1', domain: 'firm.example', kind: 'watch' });
  watch.mock.mockImplementation(async () => ({}));
  t.mock.method(FirmNewsAction, 'findOne', async () => ({ people_found: 2 }));
  const res = await call(news.findNewsPeople);
  assert.equal(res.code, 200);
  assert.equal(res.body.data.people_found, 2);
  assert.equal(provider.mock.callCount(), 0);
});

test('a news draft uses the headline and never congratulates on a new job', async (t) => {
  t.mock.method(Users, 'findByPk', async () => ({ firstName: 'Sam', lastName: 'Seller', companyName: 'Acme', organization_id: 'org-1' }));
  t.mock.method(CustomerPref, 'findOne', async () => ({ ICP: {}, BP: {} }));
  t.mock.method(MomentSetting, 'findByPk', async () => null);
  const find = t.mock.method(FirmNews, 'findByPk', async () => item);
  const ai = t.mock.method(aiService, 'request', async () => ({ data: { subject: 's', body: 'b' } }));
  const moment = { type: 'news', news_id: ID, user_id: 'user-1', full_name: 'Ada Example', title: 'Head', company_name: 'Example', started_on: '2026-12-22' };
  await generateMomentDraft(moment);
  const [system, user] = ai.mock.calls[0].arguments[0].messages;
  assert.equal(JSON.parse(user.content).recipient.company_news.headline, item.headline);
  assert.doesNotMatch(system.content, /congratulating|new role/);
  find.mock.mockImplementation(async () => null);
  await assert.rejects(generateMomentDraft(moment), /no longer exists/);
});

test('an admin can check only a watched firm, and not twice in a row', async (t) => {
  const { startNewsRun } = require('../dist/controllers/adminControllers/newsRuns');
  const { FirmNewsSource } = require('../dist/models/FirmNews');
  const start = async (domain) => {
    const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await startNewsRun({ body: { domain }, user: { id: 'admin-1' } }, res);
    return res.code;
  };
  const watch = t.mock.method(MomentFirm, 'findOne', async () => null);
  assert.equal(await start('not an address'), 400);
  assert.equal(await start(undefined), 400);
  assert.equal(watch.mock.callCount(), 0);
  assert.equal(await start('https://www.firm.example/news'), 404);
  assert.deepEqual(watch.mock.calls[0].arguments[0].where, { domain: 'firm.example', kind: 'watch' });
  watch.mock.mockImplementation(async () => ({}));
  t.mock.method(FirmNewsSource, 'findOrCreate', async () => []);
  t.mock.method(FirmNewsSource, 'update', async () => [0]);
  assert.equal(await start('firm.example'), 409);
});
