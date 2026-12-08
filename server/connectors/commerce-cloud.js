'use strict';
/**
 * Live Salesforce B2C Commerce Cloud connector (OCAPI Shop + SCAPI Shopper).
 * Tokens come from env credentials (SLAS client_credentials or OCAPI OAuth)
 * and are cached in memory only.
 */
const { commerceCredentials, isUsableCredential } = require('../config');
const { explainResponse, explainNetworkError } = require('../lib/errors');
const { ConnectorError } = require('./salesforce');

const tokenCache = new Map();

/** A usable private secret typed into the environment file wins over a public client id stored in .env. */
function mergeEnvironmentCredentials(project, creds) {
  try {
    const envs = require('../engine/environments');
    const vars = envs.valuesToMap((envs.active(project && project.id) || {}).values);
    const secret = [vars.private_client_secret, vars.ccClientSecret, vars.client_secret].find(isUsableCredential) || '';
    const privateId = [vars.private_client_id, vars.ccClientId].find(isUsableCredential) || '';
    if (secret) {
      return { clientId: privateId || (creds && creds.clientId) || '', clientSecret: secret };
    }
  } catch { /* unit tests construct connectors without a stored environment */ }
  return creds;
}

function commerceCfg(project) {
  return (project.integrationConfig && project.integrationConfig.commerce) || {};
}

class CommerceCloudConnector {
  constructor(project) {
    this.project = project;
    this.kind = 'live-commerce';
    this.cfg = commerceCfg(project);
    this.creds = mergeEnvironmentCredentials(project, commerceCredentials(this.cfg.credentialRef || project.credentialRef));
  }

  /** Use a client id and secret typed on Test connection. Unusable or blank values stay as already stored. */
  useCredentials(next) {
    if (!next) return;
    const typedId = isUsableCredential(next.clientId) ? String(next.clientId).trim() : '';
    const typedSecret = isUsableCredential(next.clientSecret) ? String(next.clientSecret).trim() : '';
    if (!typedId && !typedSecret) return;
    const clientId = typedId || (this.creds && this.creds.clientId) || '';
    const clientSecret = typedSecret || (this.creds && this.creds.clientSecret) || '';
    if (!clientId) return;
    this.creds = { clientId, clientSecret };
    tokenCache.delete(this.project.id + ':sfcc');
  }

  get available() {
    return Boolean(this.cfg.host || this.cfg.shortCode || this.cfg.orgId);
  }

  unavailableExplanation() {
    return {
      code: 'COMMERCE_NOT_CONFIGURED',
      title: 'Salesforce Commerce Cloud is not connected. OCAPI/SCAPI tests cannot run against a live storefront.',
      cause: 'Need a SLAS client id (public) or client id and secret (private), plus a host or shortCode+orgId on the project.',
      action: 'Open Connections → Commerce Cloud, save the storefront identifiers and credential prefix, then add SFCC_<PREFIX>_* to .env (or use Save to .env on loopback) and Test connections.',
      category: 'configuration',
      evidence: [],
    };
  }

  async token() {
    if (!this.creds) throw new ConnectorError(this.unavailableExplanation());
    const key = this.project.id + ':sfcc';
    const cached = tokenCache.get(key);
    if (cached && cached.expiresAt > Date.now() + 30000) return cached;

    let url; let headers; let body;
    if (this.cfg.shortCode && this.cfg.orgId) {
      // SLAS private clients authenticate with HTTP Basic. Public clients send
      // client_id in the body. channel_id is the site id and is required for both.
      url = `https://${this.cfg.shortCode}.api.commercecloud.salesforce.com/shopper/auth/v1/organizations/${encodeURIComponent(this.cfg.orgId)}/oauth2/token`;
      const form = new URLSearchParams({ grant_type: 'client_credentials' });
      if (this.cfg.siteId) form.set('channel_id', this.cfg.siteId);
      headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      if (this.creds.clientSecret) {
        headers.Authorization = `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString('base64')}`;
      } else {
        form.set('client_id', this.creds.clientId);
      }
      body = form;
    } else if (!this.creds.clientSecret) {
      throw new ConnectorError({
        code: 'COMMERCE_SECRET_REQUIRED',
        title: 'Commerce Cloud OCAPI needs a client secret.',
        cause: 'The Account Manager token endpoint only accepts a private client. This project has a client id and no secret, and no SCAPI short code.',
        action: 'Add the SLAS private client secret, or set the SCAPI short code and organization id so a public SLAS client can be used.',
        category: 'configuration',
        evidence: [],
      });
    } else {
      url = 'https://account.demandware.com/dw/oauth2/access_token';
      const basic = Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString('base64');
      body = new URLSearchParams({ grant_type: 'client_credentials' });
      headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', Authorization: `Basic ${basic}` };
    }
    let res; let json;
    try {
      res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) });
      json = await res.json().catch(() => ({}));
    } catch (e) {
      throw new ConnectorError(explainNetworkError(e, url));
    }
    if (!res.ok || !json.access_token) {
      const detail = json.error_description || json.message || json.error || '';
      if (!res.ok && !this.creds.clientSecret && this.cfg.shortCode) throw new ConnectorError(this.missingSecret(res.status, url, detail));
      throw new ConnectorError({ ...explainResponse({ status: res.status, body: json, method: 'POST', url }), title: `Commerce Cloud token request failed (${res.status})` });
    }
    const entry = { accessToken: json.access_token, expiresAt: Date.now() + Math.max(60, Number(json.expires_in || 900) - 60) * 1000 };
    tokenCache.set(key, entry);
    return entry;
  }

  missingSecret(status, url, detail) {
    const ref = this.cfg.credentialRef || this.project.credentialRef || 'PREFIX';
    const slas = detail ? ` SLAS said: ${detail}.` : '';
    return {
      code: 'COMMERCE_SECRET_REQUIRED',
      title: 'Commerce Cloud private client secret is missing',
      cause: `SLAS rejected the saved client id because the token request had no private-client secret.${slas} Site, org, and short code are not a substitute for that secret.`,
      action: `On Commerce Cloud, paste the private SLAS client id and client secret (the public client id saved as SFCC_${ref}_CLIENT_ID is not enough), then click Test connection again.`,
      category: 'configuration',
      evidence: status ? [`HTTP ${status} from POST ${url}`] : [],
    };
  }

  tokenBody(existing, opts = {}) {
    const form = new URLSearchParams();
    const raw = existing == null ? '' : String(existing);
    if (raw.trim().startsWith('{')) {
      try {
        const obj = JSON.parse(raw);
        for (const [k, v] of Object.entries(obj || {})) if (v != null && v !== '') form.set(k, String(v));
      } catch { /* defaults below */ }
    } else if (raw) {
      for (const [k, v] of new URLSearchParams(raw)) if (v !== '') form.set(k, v);
    }
    if (!form.get('grant_type')) form.set('grant_type', 'client_credentials');
    if (!form.get('channel_id') && this.cfg.siteId) form.set('channel_id', this.cfg.siteId);
    // Private SLAS clients authenticate with HTTP Basic only. client_id left in the
    // body (typical of an imported Postman request) makes SLAS return HTTP 401
    // "No valid credentials were presented" even when Basic is correct.
    if (opts.privateClient) {
      form.delete('client_id');
      form.delete('client_secret');
      return form;
    }
    if (!opts.injectClient) return form;
    if (this.creds && this.creds.clientSecret) {
      form.delete('client_id');
      form.delete('client_secret');
    } else if (this.creds && this.creds.clientId && !form.get('client_id')) {
      form.set('client_id', this.creds.clientId);
    }
    return form;
  }

  originFor(path) {
    if (/^https?:\/\//i.test(path)) return '';
    if (/\/dw\/(shop|data)\//.test(path) || path.startsWith('/s/')) {
      const host = (this.cfg.host || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (!host) throw new ConnectorError({ code: 'COMMERCE_HOST_MISSING', title: 'Commerce Cloud OCAPI host is not set.', action: 'Set the Business Manager / storefront host on Connections (e.g. xyz-001.dx.commercecloud.salesforce.com).', category: 'configuration', evidence: [] });
      return `https://${host}`;
    }
    const sc = this.cfg.shortCode;
    if (!sc) throw new ConnectorError({ code: 'COMMERCE_SHORTCODE_MISSING', title: 'Commerce Cloud short code is not set.', action: 'Set the SCAPI short code on Connections.', category: 'configuration', evidence: [] });
    return `https://${sc}.api.commercecloud.salesforce.com`;
  }

  async request(r) {
    const auth = r.auth || 'default';
    const headers = { Accept: 'application/json', ...(r.headers || {}) };
    const isTokenCall = /\/oauth2\/(token|revoke)(?:\?|$)/i.test(String(r.path || '')) || /\/dw\/oauth2\/access_token/i.test(String(r.path || ''));
    const hasAuthorization = Object.keys(headers).some((h) => /^authorization$/i.test(h) && String(headers[h] || '').trim());
    if ((auth === 'default' || auth === 'lowpriv') && !isTokenCall && !hasAuthorization) {
      const t = await this.token();
      headers.Authorization = `Bearer ${t.accessToken}`;
    } else if (auth === 'invalid') {
      headers.Authorization = 'Bearer INVALID.SFCC.TOKEN';
    }
    // auth === 'none' (or an Authorization already set from Bearer {{access_token}}) keeps the imported / captured token.
    const origin = this.originFor(r.path);
    const target = /^https?:\/\//.test(r.path) ? new URL(r.path) : new URL(origin + (r.path.startsWith('/') ? r.path : '/' + r.path));
    for (const [k, v] of Object.entries(r.query || {})) if (v !== undefined && v !== '') target.searchParams.set(k, v);
    let payload;
    if (r.bodyRaw !== undefined && r.bodyRaw !== null && r.bodyRaw !== '') {
      payload = r.bodyRaw;
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    } else if (r.body !== undefined && r.body !== null && !['GET', 'HEAD'].includes(r.method)) {
      payload = JSON.stringify(r.body);
      if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
    }
    if (isTokenCall && auth !== 'invalid') {
      const authKey = Object.keys(headers).find((h) => h.toLowerCase() === 'authorization');
      const authVal = authKey ? String(headers[authKey] || '').trim() : '';
      const hadAuth = Boolean(authVal);
      const basic = /^basic\s+/i.test(authVal);
      const willInjectBasic = !hadAuth && auth !== 'none' && this.creds && this.creds.clientSecret;
      payload = this.tokenBody(payload, { injectClient: !hadAuth && auth !== 'none', privateClient: basic || willInjectBasic });
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      if (willInjectBasic) {
        headers.Authorization = `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString('base64')}`;
      }
    }
    const started = performance.now();
    let res;
    try {
      res = await fetch(target, { method: r.method, headers, body: payload, signal: AbortSignal.timeout(r.timeoutMs || 30000), redirect: 'manual' });
    } catch (e) {
      throw new ConnectorError(explainNetworkError(e, String(target)));
    }
    const text = await res.text();
    let body;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    const hdrs = {};
    res.headers.forEach((v, k) => { hdrs[k] = v; });
    return {
      status: res.status, statusText: res.statusText, headers: hdrs, body, text,
      timeMs: Math.round(performance.now() - started), sizeBytes: Buffer.byteLength(text || ''),
      url: String(target), correlationId: hdrs['x-correlation-id'] || hdrs['sfdc-request-id'] || null,
    };
  }

  async testConnection() {
    const t0 = Date.now();
    if (!this.creds) {
      const { probeSfccHost } = require('../engine/salesforce-detect');
      const host = (this.cfg.host || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (!host) return { ok: false, ...this.unavailableExplanation() };
      const probe = await probeSfccHost(host);
      const reachable = probe.some((c) => c.status && c.status < 500);
      return {
        ok: reachable,
        kind: 'sfcc-host',
        host,
        siteId: this.cfg.siteId || null,
        probe,
        ms: Date.now() - t0,
        title: reachable ? 'SFCC host reachable' : 'SFCC host did not respond',
        text: reachable
          ? 'Business Manager / OCAPI host responded. Live shopper calls still need a SLAS client in .env (Advanced) — testers are wired from this host.'
          : 'Could not reach the Commerce Cloud host. Confirm the URL and that you can open Business Manager in the browser.',
      };
    }
    await this.token();
    const site = this.cfg.siteId || 'RefArch';
    const ver = this.cfg.ocapiVersion || 'v24_5';
    const checks = {};
    if (this.cfg.host) {
      const res = await this.request({ method: 'GET', path: `/s/${site}/dw/shop/${ver}/product_search`, query: { q: 'a', count: 1 }, auth: 'default' });
      checks.ocapi = { status: res.status, ok: res.status < 400 };
    }
    if (this.cfg.shortCode && this.cfg.orgId) {
      const res = await this.request({ method: 'GET', path: `/search/shopper-search/v1/organizations/${this.cfg.orgId}/product-search`, query: { siteId: site, q: 'a', limit: 1 }, auth: 'default' });
      checks.scapi = { status: res.status, ok: res.status < 400 };
    }
    const searchOk = Object.values(checks).some((c) => c.ok);
    let catalog = null;
    if (this.creds) {
      try { catalog = await this.fetchCatalogSample(); } catch { catalog = null; }
    }
    return {
      ok: true, kind: 'live-commerce', siteId: site, orgId: this.cfg.orgId,
      shortCode: this.cfg.shortCode, checks, catalog, ms: Date.now() - t0,
      needsSlas: !this.creds,
      note: searchOk || !Object.keys(checks).length ? '' : 'SLAS accepted the client. A shopper search did not return catalog data.',
    };
  }

  async fetchCatalogSample() {
    if (!this.creds) return { productId: null, reason: 'no-slas' };
    const site = this.cfg.siteId;
    const ver = this.cfg.ocapiVersion || 'v24_5';
    const q = this.cfg.searchQuery || 'a';
    if (this.cfg.host && site) {
      const res = await this.request({ method: 'GET', path: `/s/${site}/dw/shop/${ver}/product_search`, query: { q, count: 1 }, auth: 'default' });
      const hit = res.body && Array.isArray(res.body.hits) ? res.body.hits[0] : null;
      const id = hit && (hit.product_id || hit.productId || (hit.product && hit.product.id));
      if (id) return { productId: String(id), source: 'ocapi-search', siteId: site };
    }
    if (this.cfg.shortCode && this.cfg.orgId) {
      const res = await this.request({
        method: 'GET',
        path: `/search/shopper-search/v1/organizations/${this.cfg.orgId}/product-search`,
        query: { siteId: site, q, limit: 1 },
        auth: 'default',
      });
      const hit = res.body && Array.isArray(res.body.hits) ? res.body.hits[0] : null;
      const id = hit && (hit.productId || (hit.representedProduct && hit.representedProduct.id) || hit.product_id);
      if (id) return { productId: String(id), source: 'scapi-search', orgId: this.cfg.orgId };
    }
    return { productId: null, reason: 'empty-catalog' };
  }
}

/**
 * Badge for the Commerce Cloud card. A live project is Connected only after a
 * successful test. A failed test is Not connected. Credentials alone stay Not connected.
 */
function connectionStatus({ enabled, mode, lastTest, detected }) {
  if (!enabled) return { status: 'off', label: 'Commerce Cloud not enabled' };
  if (mode === 'demo') return { status: 'demo', label: 'Demo Commerce Cloud storefront' };
  if (lastTest && lastTest.ok === true) return { status: 'connected', label: 'Connected' };
  if (lastTest && lastTest.ok === false) return { status: 'unavailable', label: 'Not connected' };
  if (detected && detected.status === 'connected') return { status: 'connected', label: detected.label || 'Connected' };
  return { status: 'unavailable', label: 'Not connected' };
}

module.exports = { CommerceCloudConnector, commerceCfg, connectionStatus };
