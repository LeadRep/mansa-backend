'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { aiService } = require('../dist/utils/http/services/aiService');
const moduleGate = require('../dist/utils/fullenrichModule');
const { fullenrichSuggestions } = require('../dist/controllers/aiControllers/fullenrichSuggestions');
const { getFullenrichIndustries } = require('../dist/controllers/fullenrich/fullenrichController');
const { generateFullenrichAiSuggestions } = require('../dist/utils/fullenrichAiSuggestions');
const { resolveFullenrichIndustries } = require('../dist/utils/fullenrichEnums');

const reply = () => ({
  statusCode: 0,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

test('AI suggestions use canonical values and accept unknowns as unrestricted', async (t) => {
  let prompt;
  t.mock.method(aiService, 'request', async (request) => {
    prompt = request;
    return { data: { industry: 'Retail Pharmacies', functions: ['Sales'], subfunctions: ['Account Management'] } };
  });
  assert.deepEqual(await generateFullenrichAiSuggestions({ industry: 'Pharmacy' }, { role: 'Sales' }), {
    industry: 'Retail Pharmacies',
    functions: ['Sales'],
    subfunctions: ['Account Management'],
  });
  const context = JSON.parse(prompt.messages[1].content);
  assert.ok(context.allowed_industries.includes('Retail Pharmacies'));
  assert.ok(context.allowed_industries.includes('Hospitality'));
  assert.ok(context.allowed_functions_and_subfunctions.Sales.includes('Account Management'));
  aiService.request.mock.mockImplementation(async () => ({
    data: { industry: '', functions: [], subfunctions: [] },
  }));
  assert.deepEqual(await generateFullenrichAiSuggestions({}, {}), {
    industry: '', functions: [], subfunctions: [],
  });
  assert.deepEqual(resolveFullenrichIndustries('Pharmacy'), ['Retail Pharmacies']);
  assert.deepEqual(resolveFullenrichIndustries('Hospital & Health Care'), ['Hospitals and Health Care']);
});

test('invalid or inconsistent AI values fail rather than becoming search filters', async (t) => {
  const request = t.mock.method(aiService, 'request', async () => ({
    data: { industry: 'Invented', functions: [], subfunctions: [] },
  }));
  await assert.rejects(generateFullenrichAiSuggestions({}, {}), /invalid FullEnrich/);
  request.mock.mockImplementation(async () => ({
    data: { industry: '', functions: ['Sales'], subfunctions: ['Backend Engineering'] },
  }));
  await assert.rejects(generateFullenrichAiSuggestions({}, {}), /invalid FullEnrich/);
  request.mock.mockImplementation(async () => ({
    data: { industry: '', functions: ['Sales', 'Marketing'], subfunctions: ['Account Management'] },
  }));
  await assert.rejects(generateFullenrichAiSuggestions({}, {}), /invalid FullEnrich/);
});

test('settings suggestions require FullEnrich and do not save preferences', async (t) => {
  const enabled = t.mock.method(moduleGate, 'isFullenrichEnabledForUser', async () => false);
  const ai = t.mock.method(aiService, 'request', async () => ({
    data: { industry: 'Banking', functions: ['Finance'], subfunctions: ['Accounting'] },
  }));
  const req = { user: { id: 'user-1' }, body: { ICP: {}, BP: {} } };
  const res = reply();
  await fullenrichSuggestions(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(ai.mock.callCount(), 0);
  enabled.mock.mockImplementation(async () => true);
  await fullenrichSuggestions(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.data.industry, 'Banking');
  ai.mock.mockImplementation(async () => ({
    data: { industry: 'Invalid', functions: [], subfunctions: [] },
  }));
  await fullenrichSuggestions(req, res);
  assert.equal(res.statusCode, 502);
  assert.match(res.body.message, /Could not generate/);
});

test('complete industries are available to FullEnrich without changing signup options', async () => {
  const legacy = reply();
  const complete = reply();
  await getFullenrichIndustries({ query: {} }, legacy);
  await getFullenrichIndustries({ query: { scope: 'fullenrich' } }, complete);
  assert.ok(legacy.body.data.includes('Pharmacy'));
  assert.ok(!legacy.body.data.includes('Retail Pharmacies'));
  assert.ok(complete.body.data.includes('Retail Pharmacies'));
  assert.ok(complete.body.data.includes('Hospitality'));
  assert.ok(!complete.body.data.includes('Pharmacy'));
});

