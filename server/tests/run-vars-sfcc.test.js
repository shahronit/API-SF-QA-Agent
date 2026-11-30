'use strict';
/**
 * Dining / SFCC Postman env shape: vars that Live activity reported as "not set"
 * must resolve from Connections + the active environment (siteId, HOST, short_code,
 * pcl-client-id-sandbox, api-gw-host, version_2) without inventing secrets.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { interpolate } = require('../lib/template');
const envs = require('../engine/environments');
const { seedFromProject, knownFallback, applyCommerceAliases } = require('../engine/run-vars');

const DINING_PROJECT = {
  mode: 'live',
  orgKind: 'sfcc-b2c',
  apiVersion: '62.0',
  credentialRef: 'GW',
  testDataConfig: { variables: { siteId: 'PCL', shortCode: 'vqa8a34l', organization_id: 'f_ecom_blnk_003' } },
  integrationConfig: {
    orgKind: 'sfcc-b2c',
    commerce: { enabled: true, orgId: 'f_ecom_blnk_003', shortCode: 'vqa8a34l', siteId: 'PCL', credentialRef: 'GW' },
    http: { baseUrl: 'https://gw.qa-api.princess.com', credentialRef: 'GW' },
  },
};

const DINING_ENV_ROWS = [
  { key: 'host', value: 'https://{{shortCode}}.api.commercecloud.salesforce.com', enabled: true },
  { key: 'siteId', value: 'PCL', enabled: true },
  { key: 'ocapi_site', value: 'PCL', enabled: true },
  { key: 'site_id', value: '', enabled: true },
  { key: 'short_code', value: '', enabled: true },
  { key: 'shortCode', value: 'vqa8a34l', enabled: true },
  { key: 'version', value: 'v2', enabled: true },
  { key: 'organizationId', value: 'f_ecom_blnk_003', enabled: true },
  { key: 'organization_id', value: 'f_ecom_blnk_003', enabled: true },
  { key: 'private_client_id', value: 'Private client when client was created in SLAS', enabled: true },
  { key: 'private_client_secret', value: 'The private client secret from SLAS admin', enabled: true },
  { key: 'public_client_id', value: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', enabled: true },
  { key: 'client_id', value: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', enabled: true },
  { key: 'c_pcl-client-id', value: '37436d81abdad802b2c8bb69fad36ffb', enabled: true },
  { key: 'pcl-client-id', value: '', enabled: true },
  { key: 'username', value: '', enabled: true },
  { key: 'password', value: '', enabled: true },
];

test('Dining env: siteId HOST short_code version_2 pcl and api-gw resolve for run templates', () => {
  const environmentVars = envs.valuesToMap(DINING_ENV_ROWS);
  assert.equal(environmentVars.private_client_id, undefined, 'description text must not seed as a credential');
  assert.equal(environmentVars.siteId, 'PCL');

  const seeded = seedFromProject(DINING_PROJECT, { environmentVars });
  applyCommerceAliases(seeded, DINING_PROJECT);

  assert.equal(seeded.siteId, 'PCL');
  assert.equal(seeded.HOST, 'https://vqa8a34l.api.commercecloud.salesforce.com');
  assert.equal(seeded.short_code, 'vqa8a34l');
  assert.equal(seeded.version_2, 'v2');
  assert.equal(seeded['pcl-client-id-sandbox'], '37436d81abdad802b2c8bb69fad36ffb');
  assert.equal(seeded['api-gw-host'], 'https://gw.qa-api.princess.com');

  const templates = [
    '/checkout/shopper-baskets/{{version_2}}/organizations/{{organizationId}}/baskets?siteId={{siteId}}',
    '{{HOST}}/checkout/shopper-baskets/{{version}}/organizations/{{organization_id}}/baskets/{{basket_id}}?siteId={{siteId}}',
    '{{api-gw-host}}/dining/locations?client={{pcl-client-id-sandbox}}',
    'https://{{shortCode}}.api.commercecloud.salesforce.com/custom/dining/v1/organizations/{{organization_id}}/availability?siteId={{siteId}}',
  ];
  for (const tpl of templates) {
    const missing = new Set();
    const out = interpolate(tpl, { ...seeded, basket_id: 'basket-demo' }, missing);
    const unresolved = [...missing].filter((m) => !m.startsWith('$'));
    assert.equal(unresolved.length, 0, `${tpl} left unresolved: ${unresolved.join(', ')} → ${out}`);
    assert.doesNotMatch(out, /\{\{/);
  }
});

test('knownFallback fills Dining blockers when seed omitted a mirror key', () => {
  const project = DINING_PROJECT;
  assert.equal(knownFallback('siteId', { ocapi_site: 'PCL' }, project), 'PCL');
  assert.equal(knownFallback('HOST', { host: 'https://x.api.commercecloud.salesforce.com' }, project), 'https://x.api.commercecloud.salesforce.com');
  assert.equal(knownFallback('short_code', { shortCode: 'vqa8a34l' }, project), 'vqa8a34l');
  assert.equal(knownFallback('pcl-client-id-sandbox', { 'c_pcl-client-id': 'abc123' }, project), 'abc123');
  assert.equal(knownFallback('api-gw-host', { httpBaseUrl: 'https://gw.qa-api.princess.com' }, project), 'https://gw.qa-api.princess.com');
});
