'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sendResponse = require('../dist/utils/http/sendResponse').default;
const { hideProviderName } = require('../dist/utils/hideProviderName');

const send = (originalUrl) => {
  const response = { req: { originalUrl }, status() { return this; }, json(body) { this.body = body; } };
  sendResponse(response, 502, 'FullEnrich search failed', null, 'Rejected by Fullenrich');
  return [response.body.message, response.body.errorMessage];
};

test('customers never see the provider name, admins do', () => {
  assert.deepEqual(send('/v1/companies/people'), ['Our data provider search failed', 'Rejected by our data provider']);
  assert.deepEqual(send('/v1/administrators'), send('/v1/users'));
  assert.deepEqual(send('/v1/admin/moments/runs'), ['FullEnrich search failed', 'Rejected by Fullenrich']);
  assert.equal(
    hideProviderName('FullEnrich may have accepted this request. Check the dashboard for job j1 before retrying.'),
    'Our data provider may have accepted this request. Contact support with reference j1 before retrying.');
  assert.equal(hideProviderName(null), null);
});
