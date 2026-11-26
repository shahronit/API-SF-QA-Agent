'use strict';
// Script downloads: the Postman collection and the Playwright spec carry every saved test
// the way the platform runs it, and neither file contains a password or token.
process.env.QA_DB_FILE = process.env.QA_DB_FILE || require('node:path').join(require('node:os').tmpdir(), `qa-exports-${process.pid}.db`);
process.env.SEED_DEMO = 'false';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { registerSecrets } = require('../lib/mask');
const postman = require('../engine/postman');
const { exportSpec, envName } = require('../engine/playwright-export');
const envs = require('../engine/environments');

const project = {
  id: 'UT-EXP', name: 'Export UT', environment: 'QA', apiVersion: '62.0', mode: 'live',
  integrationConfig: { commerce: { enabled: true, shortCode: 'abc12345', orgId: 'f_ecom_zzte_001', siteId: 'RefArch' }, http: { baseUrl: 'https://api.shop.example' } },
  testDataConfig: { variables: {} },
};

const tc = (extra) => ({
  id: 'TC-00001', seq: 10, title: 'A test', method: 'GET', endpoint: '/services/data/v62.0/limits', apiType: 'REST',
  testType: 'Functional', priority: 'P1', label: 'ASSUMED', auth: 'default', headers: {}, query: {},
  assertions: [{ type: 'status', op: 'eq', expected: 200 }], extract: [], tags: [], ...extra,
});

const TOKEN_TEST = tc({
  id: 'TC-00002', seq: 20, title: 'Get Access Token', method: 'POST', apiType: 'SCAPI',
  endpoint: '/shopper/auth/v1/organizations/{{organization_id}}/oauth2/token',
  body: { grant_type: 'client_credentials', channel_id: 'RefArch' },
  extract: [{ var: 'access_token', path: '$.access_token' }],
  extra: {
    bodyMode: 'urlencoded',
    urlencoded: [{ key: 'grant_type', value: 'client_credentials' }, { key: 'channel_id', value: 'RefArch' }],
    auth: { type: 'basic', username: '{{username}}', password: 'literal-password-123' },
    originalUrl: 'https://{{shortCode}}.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/{{organization_id}}/oauth2/token',
    tests: 'pm.test("Status 200", function () { pm.response.to.have.status(200); });',
  },
});

const HOST_TEST = tc({
  id: 'TC-00003', seq: 30, title: 'Delete basket', method: 'DELETE', apiType: 'SCAPI',
  endpoint: '{{host}}/checkout/shopper-baskets/v2/organizations/{{organization_id}}/baskets/{{basket_id}}',
  query: { siteId: '{{siteId}}' },
  headers: { 'x-session': 'sess-value-abcdef-123456' },
  assertions: [{ type: 'status', op: 'lt', expected: 400 }],
  extra: { auth: { type: 'bearer', token: '{{access_token}}' } },
});

const HTTP_TEST = tc({ id: 'TC-00004', seq: 40, title: 'Frontend health', endpoint: '/health', apiType: 'HTTP', tags: ['frontend'] });

test('Postman export keeps the imported URL, form body, auth and scripts', () => {
  registerSecrets(['sess-value-abcdef-123456']);
  const col = postman.exportCollection(project, [tc(), TOKEN_TEST, HOST_TEST, HTTP_TEST]);
  const items = col.item.flatMap((f) => f.item);
  const by = (id) => items.find((i) => i.name.startsWith(id));

  assert.equal(by('TC-00001').request.url.raw, '{{baseUrl}}/services/data/v62.0/limits');
  assert.deepEqual(by('TC-00001').request.url.host, ['{{baseUrl}}']);

  const token = by('TC-00002').request;
  assert.equal(token.url.raw, 'https://{{shortCode}}.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/{{organization_id}}/oauth2/token');
  assert.equal(token.url.protocol, 'https');
  assert.equal(token.body.mode, 'urlencoded');
  assert.deepEqual(token.body.urlencoded.map((r) => r.key), ['grant_type', 'channel_id']);
  assert.equal(token.auth.type, 'basic');
  assert.deepEqual(token.auth.basic.map((r) => r.value), ['{{username}}', '{{password}}'], 'a literal password becomes a variable');
  const script = by('TC-00002').event.find((e) => e.listen === 'test').script.exec.join('\n');
  assert.match(script, /Status 200/, 'the imported script is kept');
  assert.match(script, /pm\.collectionVariables\.set\("access_token"/, 'platform extracts are added');
  assert.doesNotThrow(() => new vm.Script(script));

  const del = by('TC-00003').request;
  assert.equal(del.url.raw, '{{host}}/checkout/shopper-baskets/v2/organizations/{{organization_id}}/baskets/{{basket_id}}?siteId={{siteId}}');
  assert.deepEqual(del.url.host, ['{{host}}']);
  assert.equal(del.auth.bearer[0].value, '{{access_token}}');
  assert.equal(del.header.find((h) => h.key === 'x-session').value, '{{x-session}}', 'a masked header becomes a variable');

  assert.equal(by('TC-00004').request.url.raw, '{{httpBaseUrl}}/health');
  assert.doesNotMatch(JSON.stringify(col), /literal-password-123|sess-value-abcdef-123456/);
});

test('Postman environment export provides the variables the collection uses', () => {
  const env = postman.exportEnvironment(project);
  const keys = env.values.map((v) => v.key);
  for (const k of ['baseUrl', 'httpBaseUrl', 'shortCode', 'organization_id']) assert.ok(keys.includes(k), `${k} is exported`);
});

test('Playwright export is valid JavaScript, carries every test and holds no secret', () => {
  registerSecrets(['sess-value-abcdef-123456']);
  const spec = exportSpec(project, [HTTP_TEST, HOST_TEST, TOKEN_TEST, tc()]);
  assert.equal(spec.file, 'UT-EXP.api.spec.js');
  assert.equal(spec.tests, 4);
  assert.doesNotThrow(() => new vm.Script(spec.text, { filename: spec.file }));
  assert.match(spec.text, /require\('@playwright\/test'\)/);
  assert.doesNotMatch(spec.text, /literal-password-123|sess-value-abcdef-123456/);

  const cases = JSON.parse(spec.text.match(/const CASES = (\[[\s\S]*?\n\]);/)[1]);
  assert.deepEqual(cases.map((c) => c.id), ['TC-00001', 'TC-00002', 'TC-00003', 'TC-00004'], 'tests run in suite order');
  const token = cases[1];
  assert.deepEqual(token.form, [['grant_type', 'client_credentials'], ['channel_id', 'RefArch']]);
  assert.deepEqual(token.authConfig, { type: 'basic', username: '{{username}}', password: '{{password}}' });
  assert.equal(cases[2].headers['x-session'], '{{x-session}}');
  assert.equal(cases[3].url, '{{httpBaseUrl}}/health');

  const defaults = JSON.parse(spec.text.match(/const DEFAULTS = (\{[\s\S]*?\n\});/)[1]);
  assert.equal(defaults.shortCode, 'abc12345');
  assert.equal(defaults.httpBaseUrl, 'https://api.shop.example');
  const atRunTime = JSON.parse(spec.text.match(/const PRIVATE = (\[.*\]);/)[1]);
  for (const k of ['username', 'password', 'host', 'basket_id']) assert.ok(atRunTime.includes(k), `${k} is supplied at run time`);
  assert.ok(!atRunTime.includes('access_token'), 'a value captured by an earlier test is not asked for');
  assert.equal(envName('c_pcl-client-id'), 'QA_C_PCL_CLIENT_ID');
});

test('environment checklist withholds private values and flags description text', () => {
  const view = envs.checklist({
    id: 'e1', name: 'Env', isActive: 1,
    envValues: [
      { key: 'host', value: 'https://x.example', enabled: true },
      { key: 'private_client_secret', value: 'The private client secret from SLAS admin', enabled: true },
      { key: 'ecom_customer_pw', value: 'hunter2-hunter2', enabled: true },
      { key: 'ecom_customer_id', value: 'shopper@example.com', enabled: true },
      { key: 'username', value: '', enabled: true },
      { key: 'token_ref', value: '{{access_token}}', enabled: true },
    ],
  });
  const row = (k) => view.values.find((v) => v.key === k);
  assert.deepEqual([row('host').hidden, row('host').value], [false, 'https://x.example']);
  assert.deepEqual([row('private_client_secret').hidden, row('private_client_secret').placeholder, row('private_client_secret').value], [true, true, '']);
  assert.deepEqual([row('ecom_customer_pw').hidden, row('ecom_customer_pw').set, row('ecom_customer_pw').value], [true, true, '']);
  assert.equal(row('ecom_customer_id').hidden, true, 'an e-mail address is private');
  assert.equal(row('username').set, false);
  assert.equal(row('token_ref').set, false, 'a bare {{reference}} is not a value');
  assert.doesNotMatch(JSON.stringify(view), /hunter2|shopper@example\.com|SLAS admin/);
});
