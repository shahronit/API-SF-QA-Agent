'use strict';
process.env.QA_DB_FILE = process.env.QA_DB_FILE || require('node:path').join(require('node:os').tmpdir(), `qa-auth-token-${process.pid}.db`);
process.env.SEED_DEMO = 'false';
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { applyAuth, applyCaseAuth, isSalesforceTarget } = require('../engine/auth-apply');
const { injectOAuthTokenBody } = require('../engine/oauth-inject');
const { maskDeep, registerSecrets } = require('../lib/mask');
const { secretValues } = require('../config');

const REF = 'TOKENTEST';
const PROJECT = {
  id: 'p-token',
  mode: 'live',
  credentialRef: REF,
  instanceUrl: 'https://acme.my.salesforce.com',
  apiVersion: '62.0',
};

function setCreds({ flow = 'refresh_token', refresh = 'refresh-token-acme-zzzz', secret = 'client-secret-acme-yyyy' } = {}) {
  process.env[`SF_${REF}_AUTH_FLOW`] = flow;
  process.env[`SF_${REF}_CLIENT_ID`] = 'client-id-acme-xxxx';
  process.env[`SF_${REF}_CLIENT_SECRET`] = secret;
  process.env[`SF_${REF}_REFRESH_TOKEN`] = refresh;
  process.env[`SF_${REF}_LOGIN_URL`] = 'https://acme.my.salesforce.com';
  registerSecrets(secretValues());
}

describe('project auth tokens', { concurrency: 1 }, () => {
test('Bearer with no token uses the project access token on the org only', async () => {
  const headers = {};
  let called = 0;
  const ok = await applyAuth({
    auth: 'bearer',
    authConfig: { token: '{{accessToken}}' },
    headers, query: {}, vars: {}, missing: new Set(),
    project: PROJECT,
    target: '/services/data/v62.0/limits',
    resolveToken: async () => { called += 1; return '00DxxPROJECTACCESSTOKENVALUE0001'; },
  });
  assert.equal(called, 1);
  assert.equal(headers.Authorization, 'Bearer 00DxxPROJECTACCESSTOKENVALUE0001');
  assert.equal(ok.oauth.source, 'project');

  const foreign = {};
  await assert.rejects(() => applyAuth({
    auth: 'bearer',
    authConfig: {},
    headers: foreign, query: {}, vars: {}, missing: new Set(),
    project: PROJECT,
    target: 'https://api.example.com/v1/orders',
    resolveToken: async () => { called += 1; return 'should-not-send'; },
  }), (e) => e.status === 400 && /Paste a bearer token/.test(e.message));
  assert.equal(called, 1);
  assert.equal(foreign.Authorization, undefined);

  const pasted = {};
  await applyAuth({
    auth: 'bearer',
    authConfig: { token: 'pasted-by-user' },
    headers: pasted, query: {}, vars: {}, missing: new Set(),
    project: PROJECT,
    target: 'https://api.example.com/v1/orders',
    resolveToken: async () => { called += 1; return 'nope'; },
  });
  assert.equal(called, 1);
  assert.equal(pasted.Authorization, 'Bearer pasted-by-user');
});

test('OAuth 2.0 with no token URL uses the project token; refresh grant fills a blank refresh token', async () => {
  setCreds();
  const headers = {};
  await applyAuth({
    auth: 'oauth2',
    authConfig: {},
    headers, query: {}, vars: {}, missing: new Set(),
    project: PROJECT,
    target: 'https://acme.my.salesforce.com/services/data/v62.0/limits',
    resolveToken: async () => ({ accessToken: 'from-project-flow' }),
  });
  assert.equal(headers.Authorization, 'Bearer from-project-flow');

  let sent = '';
  const authed = {};
  await applyAuth({
    auth: 'oauth2',
    authConfig: {
      grantType: 'refresh_token',
      tokenUrl: 'https://login.salesforce.com/services/oauth2/token',
      clientId: '{{clientId}}',
      clientSecret: '',
      refreshToken: '',
    },
    headers: authed, query: {}, vars: {}, missing: new Set(),
    project: PROJECT,
    target: 'https://acme.my.salesforce.com/services/data',
    transport: { async request(spec) { sent = spec.body; return { status: 200, body: { access_token: 'exchanged-access', token_type: 'Bearer' } }; } },
  });
  const form = new URLSearchParams(sent);
  assert.equal(form.get('grant_type'), 'refresh_token');
  assert.equal(form.get('refresh_token'), 'refresh-token-acme-zzzz');
  assert.equal(form.get('client_id'), 'client-id-acme-xxxx');
  assert.equal(form.get('client_secret'), 'client-secret-acme-yyyy');
  assert.equal(authed.Authorization, 'Bearer exchanged-access');
  assert.equal(isSalesforceTarget('https://login.salesforce.com/services/oauth2/token', PROJECT), true);
  assert.equal(isSalesforceTarget('https://api.example.com/token', PROJECT), false);
});

test('token endpoint placeholders are filled and then masked', () => {
  setCreds();
  const raw = injectOAuthTokenBody(PROJECT, {
    method: 'POST',
    path: '/services/oauth2/token',
    bodyRaw: 'grant_type=refresh_token&client_id=YOUR_CLIENT_ID&client_secret=YOUR_CLIENT_SECRET&refresh_token=YOUR_REFRESH_TOKEN',
  });
  const filled = new URLSearchParams(raw);
  assert.equal(filled.get('client_id'), 'client-id-acme-xxxx');
  assert.equal(filled.get('client_secret'), 'client-secret-acme-yyyy');
  assert.equal(filled.get('refresh_token'), 'refresh-token-acme-zzzz');

  const kept = new URLSearchParams(injectOAuthTokenBody(PROJECT, {
    method: 'POST',
    path: 'https://acme.my.salesforce.com/services/oauth2/token',
    bodyRaw: 'grant_type=client_credentials&client_id=already-real-id&client_secret=YOUR_CLIENT_SECRET',
  }));
  assert.equal(kept.get('client_id'), 'already-real-id');
  assert.equal(kept.get('client_secret'), 'client-secret-acme-yyyy');

  const negative = 'grant_type=qa_not_a_grant&client_id=QA_PLACEHOLDER_CLIENT_ID';
  assert.equal(injectOAuthTokenBody(PROJECT, { method: 'POST', path: '/services/oauth2/token', bodyRaw: negative }), negative);
  assert.equal(injectOAuthTokenBody(PROJECT, {
    method: 'POST', path: '/services/data/v62.0/sobjects/Account',
    bodyRaw: 'client_id=YOUR_CLIENT_ID',
  }), 'client_id=YOUR_CLIENT_ID');

  const masked = maskDeep(raw);
  assert.equal(raw.includes('refresh-token-acme-zzzz'), true);
  assert.equal(raw.includes('client-secret-acme-yyyy'), true);
  assert.equal(masked.includes('refresh-token-acme-zzzz'), false);
  assert.equal(masked.includes('client-secret-acme-yyyy'), false);
});

test('JWT assertion placeholder is signed only for the jwt flow', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const keyFile = path.join(os.tmpdir(), `qa-jwt-${process.pid}.pem`);
  fs.writeFileSync(keyFile, pem, { mode: 0o600 });
  process.env[`SF_${REF}_AUTH_FLOW`] = 'jwt';
  process.env[`SF_${REF}_CLIENT_ID`] = 'client-id-acme-xxxx';
  process.env[`SF_${REF}_USERNAME`] = 'integration.user@example.com';
  process.env[`SF_${REF}_PRIVATE_KEY_PATH`] = keyFile;
  process.env[`SF_${REF}_LOGIN_URL`] = 'https://acme.my.salesforce.com';
  const body = 'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=YOUR_SIGNED_JWT';
  const signed = new URLSearchParams(injectOAuthTokenBody(PROJECT, { method: 'POST', path: '/services/oauth2/token', bodyRaw: body }));
  assert.notEqual(signed.get('assertion'), 'YOUR_SIGNED_JWT');
  assert.match(signed.get('assertion'), /^eyJ/);

  process.env[`SF_${REF}_AUTH_FLOW`] = 'refresh_token';
  assert.equal(injectOAuthTokenBody(PROJECT, { method: 'POST', path: '/services/oauth2/token', bodyRaw: body }), body);
  fs.unlinkSync(keyFile);
});

test('imported Basic auth is sent, and empty environment variables are reported', async () => {
  const headers = {};
  const sent = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', password: 'slas-private-secret' } } },
    headers, query: {}, vars: {}, project: PROJECT, target: 'https://short.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(sent.auth, 'none');
  assert.equal(sent.blocked, undefined);
  assert.equal(headers.Authorization, `Basic ${Buffer.from('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:slas-private-secret').toString('base64')}`);

  const empty = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' } } },
    headers: {}, query: {}, vars: { username: '', password: '' }, project: PROJECT, target: '/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(empty.blocked.code, 'SLAS_PRIVATE_SECRET_MISSING');
  assert.equal(empty.blocked.title, 'SLAS private client secret is missing');
});

test('SLAS Basic auth uses private_client_* or SFCC env when username/password are empty', async () => {
  const fromEnv = {};
  const viaVars = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' } } },
    headers: fromEnv, query: {},
    vars: { username: '', password: '', private_client_id: 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff', private_client_secret: 'slas-from-environment-file' },
    project: PROJECT,
    target: '/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(viaVars.blocked, undefined);
  assert.equal(viaVars.source, 'slas-fallback');
  assert.equal(fromEnv.Authorization, `Basic ${Buffer.from('bbbbbbbb-cccc-dddd-eeee-ffffffffffff:slas-from-environment-file').toString('base64')}`);

  process.env.SFCC_TOKENTEST_CLIENT_ID = 'cccccccc-dddd-eeee-ffff-000000000000';
  process.env.SFCC_TOKENTEST_CLIENT_SECRET = 'slas-from-dotenv-secret';
  const fromDotEnv = {};
  const viaCreds = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' } } },
    headers: fromDotEnv, query: {},
    vars: { username: '', password: '' },
    project: { ...PROJECT, integrationConfig: { commerce: { credentialRef: 'TOKENTEST', enabled: true } } },
    target: 'https://x.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(viaCreds.blocked, undefined);
  assert.equal(fromDotEnv.Authorization, `Basic ${Buffer.from('cccccccc-dddd-eeee-ffff-000000000000:slas-from-dotenv-secret').toString('base64')}`);
  delete process.env.SFCC_TOKENTEST_CLIENT_ID;
  delete process.env.SFCC_TOKENTEST_CLIENT_SECRET;

  const masked = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' } } },
    headers: {}, query: {},
    vars: { username: '••••••••', password: '••••••••' },
    project: PROJECT,
    target: '/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(masked.blocked.code, 'SLAS_PRIVATE_SECRET_MISSING');

  process.env.SFCC_TOKENTEST_CLIENT_ID = 'dddddddd-eeee-ffff-0000-111111111111';
  delete process.env.SFCC_TOKENTEST_CLIENT_SECRET;
  const privateMissingSecret = await applyCaseAuth({
    tc: {
      title: 'SLAS - Private Client - Guest - Access Token',
      auth: 'default',
      extra: { auth: { type: 'basic', username: '{{username}}', password: '{{password}}' } },
    },
    headers: {}, query: {},
    vars: {
      username: '',
      password: '',
      private_client_id: 'Private client when client was created in SLAS',
      private_client_secret: 'The private client secret from SLAS admin',
      public_client_id: 'dddddddd-eeee-ffff-0000-111111111111',
    },
    project: { ...PROJECT, integrationConfig: { commerce: { credentialRef: 'TOKENTEST', enabled: true } } },
    target: '/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(privateMissingSecret.blocked.code, 'SLAS_PRIVATE_SECRET_MISSING',
    'must block private-client SLAS instead of sending a public client_id body that returns HTTP 401');
  assert.match(privateMissingSecret.blocked.action, /SFCC_TOKENTEST_CLIENT_SECRET|private_client_secret/);
  delete process.env.SFCC_TOKENTEST_CLIENT_ID;

  process.env.SFCC_TOKENTEST_CLIENT_ID = 'private-from-dotenv-id';
  process.env.SFCC_TOKENTEST_CLIENT_SECRET = 'private-from-dotenv-secret';
  const paired = {};
  const viaPair = await applyCaseAuth({
    tc: { auth: 'default', extra: { auth: { type: 'basic', username: '{{private_client_id}}', password: '{{private_client_secret}}' } } },
    headers: paired, query: {},
    vars: {
      private_client_id: 'Private client when client was created in SLAS',
      private_client_secret: 'The private client secret from SLAS admin',
      client_id: 'public-client-should-not-be-basic-user',
      access_token: 'stale-shopper-token',
    },
    project: { ...PROJECT, integrationConfig: { commerce: { credentialRef: 'TOKENTEST', enabled: true } } },
    target: 'https://short.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/f_ecom_x/oauth2/token',
  });
  assert.equal(viaPair.blocked, undefined);
  assert.equal(paired.Authorization, `Basic ${Buffer.from('private-from-dotenv-id:private-from-dotenv-secret').toString('base64')}`,
    'description text and a public client_id must not be sent; use the same SFCC private pair as Try an API');
  delete process.env.SFCC_TOKENTEST_CLIENT_ID;
  delete process.env.SFCC_TOKENTEST_CLIENT_SECRET;
});
});
