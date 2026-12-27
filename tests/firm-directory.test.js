'use strict';

process.env.APP_SECRET ||= 'test-secret';

const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const { nameKey, toCountryCode, firmWebsite, toLei, withNameTypes } = require('../dist/utils/services/firmDirectory/normalize');
const { eachCsvRow, eachXmlNode, matchingLines } = require('../dist/utils/services/firmDirectory/files');
const { readIapd } = require('../dist/utils/services/firmDirectory/sources/americas');
const { csvSource } = require('../dist/utils/services/firmDirectory/sources/global');
const { FIRM_SOURCES } = require('../dist/utils/services/firmDirectory/sources');
const { prepare, isDue, storeRecords } = require('../dist/utils/services/firmDirectory/sync');
const { database } = require('../dist/configs/database/database');
const { InvestmentFirm, InvestmentFirmSource, InvestmentFirmSync } = require('../dist/models/InvestmentFirm');

const { getInvestmentFirms, listInvestmentFirms } = require('../dist/controllers/investmentFirmsControllers/getInvestmentFirms');
const investmentFirmsRoutes = require('../dist/routes/investmentFirmsRoutes').default;
const adminRoutes = require('../dist/routes/adminRoutes').default;
const { userAuth } = require('../dist/middlewares/userAuth');
const { adminAuth } = require('../dist/middlewares/adminAuth');
const { requireInvestmentFirm } = require('../dist/middlewares/requireInvestmentFirm');
const { updateOrganizationInvestmentFirm } = require('../dist/controllers/adminControllers/users');
const { Organizations } = require('../dist/models/Organizations');
const Users = require('../dist/models/Users').default;

const LEI_A = '529900RUQ6E2Z710XY62';
const LEI_B = '9695007B9JFMLO5B3A94';

test('names are compared without case, accents or punctuation, but legal forms count', () => {
  assert.equal(nameKey('Société Générale, S.A.'), nameKey('SOCIETE GENERALE SA'));
  assert.equal(nameKey('Smith & Co. Limited'), nameKey('SMITH AND CO LTD'));
  assert.notEqual(nameKey('Example GmbH'), nameKey('Example SE'));
  assert.equal(nameKey('野村'), '野村');
});

test('countries are read from names and codes', () => {
  for (const [name, code] of [['UNITED KINGDOM', 'GB'], ['Korea, South', 'KR'], ['Taiwan,  Republic of China', 'TW'], ['Bahamas, The', 'BS'],
    ['Hong Kong', 'HK'], ['GERMANY', 'DE'], ['fr', 'FR'], ['CZECH REPUBLIC', 'CZ'], ['Czechia', 'CZ'], ['Russia', 'RU'], ['Turkey', 'TR'], ['Atlantis', null], ['', null]]) {
    assert.equal(toCountryCode(name), code, name);
  }
});

test('social pages are not the website of a firm', () => {
  assert.deepEqual(firmWebsite(['https://www.linkedin.com/in/x', 'HTTP://WWW.FIRM.EXAMPLE/a']), { website: 'HTTP://WWW.FIRM.EXAMPLE/a', domain: 'firm.example' });
  assert.equal(firmWebsite(['https://x.com/firm', 'music.amazon.com', 'N/A', null]), null);
  assert.equal(firmWebsite(['https://netflix.com'])?.domain, 'netflix.com');
});

test('LEI codes and types from names', () => {
  assert.equal(toLei(` ${LEI_A.toLowerCase()} `), LEI_A);
  for (const wrong of ['N/A', '0'.repeat(20), LEI_A.replace('5', '6')]) assert.equal(toLei(wrong), null, wrong);
  assert.equal(toLei(LEI_B), LEI_B);
  assert.deepEqual(withNameTypes('Example Family Office AG', ['portfolio_manager']), ['family_office', 'portfolio_manager']);
});

test('impossible figures are dropped', () => {
  const row = prepare({ sourceId: '1', name: 'A', country: 'US', types: [], employees: 300000000, aumUsd: NaN });
  assert.equal(row.employees, null);
  assert.equal(row.aum_usd, null);
  assert.equal(prepare({ sourceId: '1', name: '  ', country: 'US', types: [] }), null);
});

test('the SEC file is read, without firms that are no longer listed', async () => {
  const firm = (id, name, inner) => `<Firm><Info FirmCrdNb="${id}" BusNm="B" LegalNm="${name}"/>${inner}</Firm>`;
  const xml = `<?xml version="1.0"?><R><Firms>${firm(1, 'SMITH &amp; CO', `<MainAddr City="PARIS" Cntry="France"/><Rgstn FirmType="Registered" St="APPROVED"/>
    <WebAddrs><WebAddr>https://x.com/a</WebAddr><WebAddr>https://smith.example</WebAddr></WebAddrs><Item5A TtlEmp="7"/><Item5F Q5F2C="5000"/>
    <Item5G Q5G1="Y" Q5G2="N" Q5G7="Y"/><Item6A Q6A6="Y"/>`)}
    ${firm(2, 'FUND', '<MainAddr/><Rgstn FirmType="ERA" St="ACTIVE"/>')}
    ${firm(3, 'GONE', '<MainAddr/><Rgltrs><Rgltr Cd="VA" St="TERMINATED"/></Rgltrs>')}</Firms></R>`;
  const firms = [];
  await readIapd(Readable.from([Buffer.from(xml.slice(0, 90)), Buffer.from(xml.slice(90))]), (item) => firms.push(item));
  assert.deepEqual(firms.map((item) => [item.sourceId, item.name, item.country, item.types]), [
    ['1', 'SMITH & CO', 'FR', ['financial_advisor', 'manager_selection', 'insurance_broker']], ['2', 'FUND', 'US', ['asset_manager']],
  ]);
  assert.equal(prepare(firms[0]).domain, 'smith.example');
  assert.deepEqual([firms[0].employees, firms[0].aumUsd], [7, 5000]);
  await assert.rejects(eachXmlNode(Readable.from(['<a><b>']), 'utf8', {}), /incomplete/);
});

test('files prepared by hand are checked row by row', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firm-csv-'));
  const file = path.join(dir, 'a.csv');
  const load = (content) => { fs.writeFileSync(file, content); return csvSource('sg_mas', true).load({ dir, file }); };
  try {
    const [firm] = await load('\ufeffname,country,types\n"Example, Pte",Singapore,asset_manager|family_office\n');
    assert.deepEqual([firm.name, firm.country, firm.types], ['Example, Pte', 'SG', ['asset_manager', 'family_office']]);
    await assert.rejects(load('name,country,types\nA,SG,bakery\n'), /Row 2 has the unknown type/);
    await assert.rejects(load('name,country\nA,Atlantis\n'), /Row 2 needs/);
    await assert.rejects(load('name,country\nA,SG\nA,SG\n'), /Row 3 repeats/);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('quotes escaped with a backslash are read', async () => {
  const rows = [];
  await eachCsvRow(Readable.from(['"a";"b"\n"x \\"y\\"";"z"\n']), { delimiter: ';', escape: '\\' }, (row) => rows.push({ ...row }));
  assert.deepEqual(rows, [{ a: 'x "y"', b: 'z' }]);
});

test('only the useful lines of a large file are kept, wherever it is cut', async () => {
  const content = 'id,code\n1,"66300 - a"\n2,"99999 - b"\n3,"66300 - é"';
  for (let size = 1; size < 30; size += 1) {
    const bytes = Buffer.from(content);
    const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, n) => bytes.subarray(n * size, (n + 1) * size));
    let kept = '';
    for await (const part of matchingLines(Readable.from(chunks, { objectMode: false }), /"66300 - /)) kept += part;
    assert.equal(kept, 'id,code\n1,"66300 - a"\n3,"66300 - é"', `chunks of ${size}`);
  }
});

test('large files are only read on the first Sunday of the month', () => {
  const due = (day) => FIRM_SOURCES.filter((source) => isDue(source, new Date(2026, 10, day))).map((source) => source.key);
  assert.ok(due(1).includes('gb_companies_house'));
  assert.ok(!due(8).includes('gb_companies_house'));
  assert.ok(due(8).includes('us_iapd'));
  assert.ok(!due(1).includes('nordic_research'));
  assert.equal(new Set(FIRM_SOURCES.map((source) => source.key)).size, FIRM_SOURCES.length);
});

test('the list refuses filters it does not know', async () => {
  for (const query of [{ type: 'bakery' }, { country: 'France' }, { page: '0' }, { page: '1.5' }, { search: ['a', 'b'] }, { search: 'a'.repeat(101) }]) {
    let code;
    await getInvestmentFirms({ query }, { status(value) { code = value; return this; }, json() {} });
    assert.equal(code, 400, JSON.stringify(query));
  }
});

test('the list needs a login and the switch, and only admins can change the switch', async (t) => {
  const [route] = investmentFirmsRoutes.stack;
  assert.deepEqual(route.route.stack.map((layer) => layer.handle), [userAuth, requireInvestmentFirm, getInvestmentFirms]);
  const guard = adminRoutes.stack.findIndex((layer) => layer.handle === adminAuth);
  const toggle = adminRoutes.stack.findIndex((layer) => layer.route?.path === '/organizations/:organizationId/investment-firm');
  assert.ok(guard >= 0 && toggle > guard);
  assert.equal(Organizations.getAttributes().investmentFirm.defaultValue, false);

  const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; } });
  for (const enabled of [false, true]) {
    t.mock.method(Users, 'findByPk', async () => ({ organization_id: 'org-1' }));
    t.mock.method(Organizations, 'findByPk', async () => ({ investmentFirm: enabled }));
    const res = response();
    let passed = false;
    await requireInvestmentFirm({ user: { id: 'user-1' } }, res, () => { passed = true; });
    assert.deepEqual([passed, res.code], [enabled, enabled ? undefined : 403]);
    t.mock.restoreAll();
  }

  const organization = { organization_id: 'org-1', async update(values) { Object.assign(this, values); } };
  t.mock.method(Organizations, 'findByPk', async () => organization);
  const res = response();
  await updateOrganizationInvestmentFirm({ params: { organizationId: 'org-1' }, body: { enabled: true } }, res);
  assert.deepEqual(res.body.data.organization, { organization_id: 'org-1', investmentFirm: true });
  const refused = response();
  await updateOrganizationInvestmentFirm({ params: { organizationId: 'org-1' }, body: { enabled: 'yes' } }, refused);
  assert.equal(refused.code, 400);
});

// These tests empty the directory tables, so they only run on a local database whose name ends in _test.
const canUseDatabase = process.env.FIRM_DIRECTORY_DB_TESTS === '1'
  && ['localhost', '127.0.0.1'].includes(process.env.DB_HOST) && /_test$/.test(process.env.DB_DATABASE || '');

describe('storing registers', { skip: canUseDatabase ? false : 'needs FIRM_DIRECTORY_DB_TESTS=1 and a local *_test database' }, () => {
  const source = (key, extra = {}) => ({ key, label: key, regulated: true, priority: 10, namesUnique: true, minRecords: 1, schedule: 'weekly', ...extra });
  const firm = (sourceId, name, extra = {}) => ({ sourceId, name, country: 'FR', types: ['asset_manager'], ...extra });
  const firms = () => InvestmentFirm.findAll({ order: [['name', 'ASC']], raw: true });
  const A = source('a');
  const B = source('b', { priority: 50, regulated: false });

  before(async () => { for (const model of [InvestmentFirm, InvestmentFirmSource, InvestmentFirmSync]) await model.sync(); });
  beforeEach(() => database.query('TRUNCATE "InvestmentFirms", "InvestmentFirmSources", "InvestmentFirmSyncs"'));
  after(() => database.close());

  test('the same firm in two registers is one firm, completed by both', async () => {
    await storeRecords(A, [firm('1', 'Éxample S.A.', { lei: LEI_A })]);
    await storeRecords(B, [firm('x', 'EXAMPLE SA', { website: 'example.fr', types: ['family_office'] }), firm('y', 'Other name', { lei: LEI_A })]);
    const all = await firms();
    assert.equal(all.length, 1);
    assert.deepEqual([all[0].name, all[0].domain, all[0].types, all[0].regulated], ['Éxample S.A.', 'example.fr', ['asset_manager', 'family_office'], true]);
  });

  test('two entries of one register join when one has a LEI and the other does not', async () => {
    await storeRecords(A, [firm('1', 'Example'), firm('2', 'EXAMPLE', { lei: LEI_A })]);
    assert.equal((await firms()).length, 1);
  });

  test('different countries, LEIs or American firms with a common name stay apart', async () => {
    await storeRecords(A, [firm('1', 'Example', { lei: LEI_A }), firm('2', 'Example', { country: 'DE' })]);
    await storeRecords(B, [firm('3', 'Example', { lei: LEI_B })]);
    assert.equal((await firms()).length, 3);
    const us = source('us', { namesUnique: false });
    await storeRecords(us, [firm('7', 'Smith', { country: 'US' }), firm('8', 'Smith', { country: 'US' })]);
    assert.equal((await firms()).filter((item) => item.country === 'US').length, 2);
  });

  test('a LEI copied to many firms does not join them', async () => {
    await storeRecords(A, ['One', 'Two', 'Three'].map((name) => firm(name, name, { lei: LEI_A })));
    const all = await firms();
    assert.equal(all.length, 3);
    assert.ok(all.every((item) => item.lei === null));
  });

  test('importing twice changes nothing', async () => {
    const list = [firm('1', 'One', { lei: LEI_A }), firm('2', 'Two', { country: null })];
    assert.deepEqual(await storeRecords(A, list), { records: 2, added: 2, changed: 0, ended: 0 });
    const first = await firms();
    assert.deepEqual(await storeRecords(A, list), { records: 2, added: 0, changed: 0, ended: 0 });
    assert.deepEqual(await firms(), first);
  });

  test('a firm that leaves its register becomes inactive, then active again with the same id', async () => {
    const list = ['1', '2', '3', '4'].map((id) => firm(id, `Firm ${id}`));
    await storeRecords(A, list);
    const { id } = (await firms())[3];
    assert.equal((await storeRecords(A, list.slice(0, 3))).ended, 1);
    assert.equal((await InvestmentFirm.findByPk(id)).status, 'inactive');
    assert.equal((await storeRecords(A, list)).changed, 1);
    assert.equal((await InvestmentFirm.findByPk(id)).status, 'active');
  });

  test('a renamed firm keeps its id', async () => {
    await storeRecords(A, [firm('1', 'Old')]);
    const [{ id }] = await firms();
    assert.equal((await storeRecords(A, [firm('1', 'New')])).changed, 1);
    assert.deepEqual((await firms()).map((item) => [item.id, item.name]), [[id, 'New']]);
  });

  test('a broken register changes nothing', async () => {
    await storeRecords(A, Array.from({ length: 10 }, (_, n) => firm(String(n), `Firm ${n}`)));
    await assert.rejects(storeRecords(A, [firm('0', 'Changed')]), /1 of 10 known firms/);
    await assert.rejects(storeRecords({ ...A, minRecords: 50 }, [firm('0', 'Changed')]), /at least 50 expected/);
    const all = await firms();
    assert.equal(all.length, 10);
    assert.ok(all.every((item) => item.status === 'active' && item.name !== 'Changed'));
  });

  test('the list is searched, filtered and counted', async () => {
    await storeRecords(A, [
      firm('1', 'Société Alpha', { aumUsd: 10, website: 'alpha.example' }),
      firm('2', 'Beta 100% Capital', { country: 'DE', aumUsd: 20, types: ['family_office', 'asset_manager'] }),
      firm('3', 'Gamma'), firm('4', 'Gone'),
    ]);
    await storeRecords(A, [
      firm('1', 'Société Alpha', { aumUsd: 10, website: 'alpha.example' }),
      firm('2', 'Beta 100% Capital', { country: 'DE', aumUsd: 20, types: ['family_office', 'asset_manager'] }),
      firm('3', 'Gamma'),
    ]);
    const names = async (filters) => (await listInvestmentFirms(filters, 1)).firms.map((item) => item.name);
    assert.deepEqual(await names({}), ['Beta 100% Capital', 'Société Alpha', 'Gamma']);
    assert.deepEqual(await names({ search: 'SOCIETE' }), ['Société Alpha']);
    assert.deepEqual(await names({ search: 'https://www.alpha.ex' }), ['Société Alpha']);
    assert.deepEqual(await names({ search: '%' }), []);
    const german = await listInvestmentFirms({ country: 'DE', type: 'family_office' }, 1);
    assert.equal(german.total, 1);
    assert.equal(german.firms[0].aum_usd, 20);
    assert.deepEqual(german.countries, [{ country: 'DE', count: 1 }]);
    assert.deepEqual(german.types.filter((item) => item.count), [{ type: 'asset_manager', count: 1 }, { type: 'family_office', count: 1 }]);
    assert.deepEqual((await listInvestmentFirms({}, 2)).firms, []);
  });
});
