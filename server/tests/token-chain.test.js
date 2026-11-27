'use strict';
/**
 * Token chain: Get Access Token → Custom Dining must send the captured Bearer,
 * matching Try an API (Postman test scripts set access_token / app_token).
 */
process.env.QA_DB_FILE = process.env.QA_DB_FILE || require('node:path').join(require('node:os').tmpdir(), `qa-token-chain-${process.pid}.db`);
process.env.SEED_DEMO = 'false';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { executeOne } = require('../engine/runner');
const { importCollection } = require('../engine/postman');

test('captured access_token from Get Access Token is sent on the next SCAPI call', async () => {
  const drafts = importCollection({
    info: { name: 'Dining', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [{
      name: 'Get Access Token',
      request: {
        method: 'POST',
        url: '/shopper/auth/v1/organizations/{{organization_id}}/oauth2/token',
        auth: { type: 'basic', basic: [{ key: 'username', value: 'client-id' }, { key: 'password', value: 'client-secret' }] },
        body: { mode: 'urlencoded', urlencoded: [{ key: 'grant_type', value: 'client_credentials' }, { key: 'channel_id', value: 'PCL' }] },
      },
      event: [{ listen: 'test', script: { exec: [
        'var jsonBody = pm.response.json();',
        'pm.environment.set("access_token", jsonBody.access_token);',
      ] } }],
    }, {
      name: 'Custom Dining Availability API',
      request: {
        method: 'GET',
        url: '/custom/dining/v1/organizations/{{organization_id}}/availability/ships',
        header: [{ key: 'Authorization', value: 'Bearer {{access_token}}' }],
      },
    }],
  });
  const getToken = { id: 'TC-TOK', seq: 10, status: 'ready', ...drafts[0], projectId: 'p1' };
  const dining = { id: 'TC-DIN', seq: 20, status: 'ready', ...drafts[1], projectId: 'p1' };
  assert.equal(dining.auth, 'none');
  assert.equal(dining.apiType, 'SCAPI');
  assert.match(dining.headers.Authorization, /access_token/);

  const sent = [];
  const sf = {
    available: true,
    async request(r) {
      sent.push({ path: r.path, auth: r.auth, authorization: (r.headers && (r.headers.Authorization || r.headers.authorization)) || '' });
      if (/oauth2\/token/i.test(r.path)) {
        return {
          status: 200, statusText: 'OK', headers: {}, body: { access_token: 'guest-token-from-slas', token_type: 'Bearer', expires_in: 1800 },
          text: '{"access_token":"guest-token-from-slas"}', timeMs: 5, sizeBytes: 40, url: `https://x.api.commercecloud.salesforce.com${r.path}`,
        };
      }
      const authz = r.headers.Authorization || r.headers.authorization || '';
      const ok = authz === 'Bearer guest-token-from-slas';
      return {
        status: ok ? 200 : 401, statusText: ok ? 'OK' : 'Unauthorized', headers: {},
        body: ok ? { available: true } : { title: 'Unauthorized', detail: 'Invalid token provided.' },
        text: ok ? '{"available":true}' : '{"detail":"Invalid token provided."}',
        timeMs: 5, sizeBytes: 20, url: `https://x.api.commercecloud.salesforce.com${r.path}`,
        requestHeaders: r.headers,
      };
    },
  };
  const project = {
    id: 'p1', mode: 'demo', environment: 'QA', apiVersion: '62.0',
    integrationConfig: { orgKind: 'sfcc-b2c', commerce: { enabled: true, orgId: 'f_ecom_x', shortCode: 'abc', siteId: 'PCL' } },
  };
  const vars = { organization_id: 'f_ecom_x', organizationId: 'f_ecom_x', shortCode: 'abc' };
  const varSource = {};
  const created = [];

  const r1 = await executeOne({
    tc: getToken,
    base: { id: 'r1', runId: 'EX-1', projectId: 'p1', testCaseId: getToken.id, seq: 1, title: getToken.title, method: getToken.method, endpoint: getToken.endpoint },
    sf, project, vars, varSource, run: { id: 'EX-1', options: {} }, created, contractCache: {},
  });
  assert.equal(r1.status, 'passed', r1.error && r1.error.title);
  assert.equal(vars.access_token, 'guest-token-from-slas');

  const r2 = await executeOne({
    tc: dining,
    base: { id: 'r2', runId: 'EX-1', projectId: 'p1', testCaseId: dining.id, seq: 2, title: dining.title, method: dining.method, endpoint: dining.endpoint },
    sf, project, vars, varSource, run: { id: 'EX-1', options: {} }, created, contractCache: {},
  });
  assert.equal(r2.status, 'passed', `${r2.status} ${r2.error && r2.error.title} auth=${sent[1] && sent[1].authorization}`);
  assert.equal(sent[1].authorization, 'Bearer guest-token-from-slas');
  assert.equal(sent[1].auth, 'none');
});

test('commerce connector keeps an Authorization header already set on the request', async () => {
  const { CommerceCloudConnector } = require('../connectors/commerce-cloud');
  const calls = [];
  const prev = global.fetch;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), authorization: opts.headers.Authorization });
    return {
      ok: true, status: 200, statusText: 'OK',
      text: async () => '{"ok":true}',
      headers: { forEach() {} },
    };
  };
  try {
    const c = new CommerceCloudConnector({
      id: 'p1', mode: 'live', credentialRef: 'X',
      integrationConfig: { commerce: { enabled: true, shortCode: 'abc', orgId: 'f_ecom_x', siteId: 'PCL', credentialRef: 'X' } },
    });
    // Force available without real creds for this path — Authorization already set, so token() is not used.
    Object.defineProperty(c, 'creds', { value: null });
    const res = await c.request({
      method: 'GET',
      path: '/custom/dining/v1/organizations/f_ecom_x/availability',
      headers: { Authorization: 'Bearer guest-token-from-slas' },
      auth: 'default',
    });
    assert.equal(res.status, 200);
    assert.equal(calls[0].authorization, 'Bearer guest-token-from-slas');
  } finally {
    global.fetch = prev;
  }
});

test('a suite call sends the same cookie jar Try an API stored for that host', async () => {
  const { repo, now } = require('../db');
  const { upsert } = require('../engine/cookie-jar');
  const pid = 'p-cookie';
  if (!repo.get('projects', pid)) {
    repo.insert('projects', {
      id: pid, name: 'Cookie', environment: 'QA', mode: 'demo', apiVersion: '62.0',
      instanceUrl: 'https://example.my.salesforce.com', status: 'active', createdAt: now(), updatedAt: now(),
    });
  }
  upsert(pid, { name: 'sid', value: 'abc', path: '/', domain: 'example.my.salesforce.com' }, 'example.my.salesforce.com');
  const sent = [];
  const sf = {
    available: true,
    async request(r) {
      sent.push(r.headers || {});
      return { status: 200, statusText: 'OK', headers: {}, body: {}, text: '{}', timeMs: 1, sizeBytes: 2, url: 'https://example.my.salesforce.com/services/data/v62.0/limits' };
    },
  };
  const project = repo.get('projects', pid);
  const tc = {
    id: 'TC-CK', status: 'ready', method: 'GET', endpoint: '/services/data/v62.0/limits', auth: 'none',
    headers: {}, query: {}, assertions: [{ type: 'status', op: 'eq', expected: 200 }],
    apiType: 'REST', testType: 'Functional', title: 'limits', tags: [],
  };
  const result = await executeOne({
    tc,
    base: { id: 'rr', runId: 'EX-CK', projectId: pid, testCaseId: tc.id, seq: 1, title: tc.title, method: 'GET', endpoint: tc.endpoint },
    sf, project, vars: { apiVersion: '62.0' }, varSource: {}, run: { id: 'EX-CK', options: {} }, created: [], contractCache: {},
  });
  assert.equal(result.status, 'passed', result.error && result.error.title);
  assert.match(sent[0].Cookie || sent[0].cookie || '', /sid=abc/);
  assert.ok((result.response.cookies || []).some((c) => c.name === 'sid'));
});
