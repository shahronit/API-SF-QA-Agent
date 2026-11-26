'use strict';
// "Test this": endpoints come only from what is written; sentences match stored endpoints.
const test = require('node:test');
const assert = require('node:assert/strict');
const simple = require('../engine/simple-test');

test('only METHOD /path lines written in the text become endpoints', () => {
  const eps = simple.extractWritten([
    'As a guest I want to book a table so that I can dine.',
    'The service should get the reservation and post a confirmation.',
    '',
    'Acceptance criteria',
    '* Create reservation: POST /dining/v1/reservations returns 201',
    '{',
    '  "partySize": 2,',
    '  "date": "2026-12-01"',
    '}',
    '* GET /dining/v1/reservations/{reservationId}',
    '* `DELETE /dining/v1/reservations/:reservationId` -> 204.',
    '| GET | https://api.example.com/health?verbose=true | 200 |',
    'Missing fields: POST /dining/v1/reservations returns 400',
  ].join('\n'));
  assert.deepEqual(eps.map((e) => `${e.method} ${e.path}`), [
    'POST /dining/v1/reservations',
    'GET /dining/v1/reservations/{{reservationId}}',
    'DELETE /dining/v1/reservations/{{reservationId}}',
    'GET https://api.example.com/health',
  ]);
  assert.equal(eps[0].expectedStatus, 201);
  assert.equal(eps[0].name, 'Create reservation');
  assert.deepEqual(eps[0].body, { partySize: 2, date: '2026-12-01' });
  assert.equal(eps[1].expectedStatus, null);
  assert.equal(eps[1].body, null);
  assert.equal(eps[2].expectedStatus, 204);
  assert.deepEqual(eps[3].query, { verbose: 'true' });
  assert.equal(eps[3].expectedStatus, 200);
});

test('text without a written call yields no endpoints, and Jira monospace markup is unwrapped', () => {
  assert.deepEqual(simple.extractWritten('Guests should be able to get their reservation and delete it.'), []);
  const [ep] = simple.extractWritten('Call {{GET /services/apexrest/v1/orders}} from the portal.');
  assert.equal(`${ep.method} ${ep.path}`, 'GET /services/apexrest/v1/orders');
  const [tpl] = simple.extractWritten('POST {{baseUrl}}/orders/{{orderId}}/cancel');
  assert.equal(tpl.path, '{{baseUrl}}/orders/{{orderId}}/cancel');
});

test('a bare URL in a typed sentence is a GET; in a document it is ignored', () => {
  assert.deepEqual(simple.extractWritten('See https://example.com/docs for details.'), []);
  const [ep] = simple.extractWritten('check https://httpbin.org/status/200.', { bareUrls: true });
  assert.equal(`${ep.method} ${ep.path}`, 'GET https://httpbin.org/status/200');
});

test('OpenAPI operations keep their written path, server and declared success status', () => {
  const eps = simple.extractOpenApi({
    openapi: '3.0.0',
    servers: [{ url: 'https://api.example.com/v2/' }],
    paths: {
      '/orders': {
        post: {
          summary: 'Create order',
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { sku: { type: 'string', example: 'ABC' }, qty: { type: 'integer' } } } } } },
          responses: { 201: { description: 'Created' }, 400: { description: 'Bad' } },
        },
      },
      '/orders/{orderId}': { get: { operationId: 'getOrder', responses: { 200: { description: 'OK' }, 203: { description: 'Cached' } } } },
    },
  });
  assert.equal(eps.length, 2);
  assert.equal(`${eps[0].method} ${eps[0].path}`, 'POST https://api.example.com/v2/orders');
  assert.equal(eps[0].expectedStatus, 201);
  assert.deepEqual(eps[0].body, { sku: 'ABC', qty: 1 });
  assert.equal(eps[1].path, 'https://api.example.com/v2/orders/{{orderId}}');
  assert.deepEqual(eps[1].successStatus, [200, 203]);
});

test('shared files are recognised by content', () => {
  assert.equal(simple.detectFileKind(JSON.stringify({ info: { name: 'C' }, item: [] })), 'postman');
  assert.equal(simple.detectFileKind(JSON.stringify({ name: 'QA', values: [{ key: 'host', value: 'x' }] })), 'environment');
  assert.equal(simple.detectFileKind(JSON.stringify({ openapi: '3.0.0', paths: {} })), 'openapi');
  assert.equal(simple.detectFileKind('openapi: 3.0.0\npaths:\n  /a:\n    get: {}\n'), 'openapi');
  assert.equal(simple.detectFileKind('GET /a'), 'text');
  assert.equal(simple.detectFileKind('PK\u0003\u0004\u0000\u0000'), 'binary');
});

test('each written endpoint becomes one functional check labelled by its source', () => {
  const [ep] = simple.extractWritten('POST /services/apexrest/v1/leads returns 201');
  const d = simple.draftFor(ep, { origin: 'Jira ticket ABC-1', sourceTag: 'jira' });
  assert.equal(d.testType, 'Functional');
  assert.equal(d.apiType, 'Apex REST');
  assert.deepEqual(d.assertions, [{ type: 'status', op: 'eq', expected: 201 }]);
  assert.deepEqual(d.tags, ['simple-test', 'source:jira']);
  const plain = simple.draftFor(simple.extractWritten('GET https://api.example.com/ping')[0]);
  assert.equal(plain.apiType, 'HTTP');
  assert.deepEqual(plain.assertions, [{ type: 'status', op: 'in', expected: [200, 201, 202, 204] }]);
  assert.equal(simple.apiTypeFor('https://abc.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/x/oauth2/token'), 'SCAPI');
  assert.equal(simple.apiTypeFor('/services/data/v62.0/limits'), 'REST');
});

const STORED = [
  { id: 'TC-1', title: 'SLAS - Private Client - Guest - Access Token', method: 'POST', endpoint: 'https://{{shortCode}}.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/{{organizationId}}/oauth2/token', tags: ['imported', 'folder:SCAPI Dining Reservation'], extra: { folder: 'SCAPI Dining Reservation', collectionName: 'Dining Endpoints' } },
  { id: 'TC-2', title: 'Get Reservation', method: 'GET', endpoint: '{{baseUrl}}/dining/v1/reservations/{{reservationId}}', tags: ['folder:SCAPI Dining Reservation'], extra: { folder: 'SCAPI Dining Reservation' } },
  { id: 'TC-3', title: 'Cancel Reservation', method: 'DELETE', endpoint: '{{baseUrl}}/dining/v1/reservations/{{reservationId}}', tags: [], extra: {} },
  { id: 'TC-4', title: 'GET /services/data/v62.0/limits', method: 'GET', endpoint: '/services/data/v62.0/limits', tags: ['simple-test'] },
];

test('a plain sentence runs the stored endpoints it names', () => {
  const ids = (text) => simple.matchSentence(text, STORED).matches.map((t) => t.id);
  assert.deepEqual(ids('Test the guest access token'), ['TC-1']);
  assert.deepEqual(ids('please check that the limits API works'), ['TC-4']);
  assert.deepEqual(ids('delete the reservation'), ['TC-3']);
  assert.deepEqual(ids('test the dining reservation endpoints'), ['TC-1', 'TC-2', 'TC-3']);
  assert.deepEqual(ids('test the SCAPI folder'), []);
  assert.deepEqual(ids('test SCAPI dining'), ['TC-1', 'TC-2']);
  assert.deepEqual(ids('test everything'), ['TC-1', 'TC-2', 'TC-3', 'TC-4']);
});

test('a sentence that names nothing stored reports the missing words and runs nothing', () => {
  const m = simple.matchSentence('test the loyalty points balance', STORED);
  assert.deepEqual(m.matches, []);
  assert.deepEqual(m.missing, ['loyalty', 'point', 'balance']);
  const partial = simple.matchSentence('test the reservation refund', STORED);
  assert.deepEqual(partial.matches, []);
  assert.deepEqual(partial.missing, ['refund']);
  assert.ok(partial.suggestions.some((t) => t.id === 'TC-2'));
  const verbOnly = simple.matchSentence('create', STORED);
  assert.deepEqual(verbOnly.matches, []);
  assert.deepEqual(simple.matchSentence('test', STORED).matches, []);
});
