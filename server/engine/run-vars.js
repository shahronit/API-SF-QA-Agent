'use strict';
/**
 * Seed run variables from project config, collection import, environments, and the org.
 * {{organization_id}} is an org/collection value — not an upstream extract.
 * SFCC Postman collections use organization_id for the Commerce realm (f_ecom_…),
 * which lives on Connections → Commerce Cloud — not a separate secret.
 */
const DEMO_ORG_ID = '00D5g000000DEMOEAA';
const DEMO_CC_ORG_ID = 'f_ecom_zzte_001';

function isSfOrgId(v) {
  return /^00D[a-zA-Z0-9]{12,15}$/i.test(String(v || ''));
}

function applyOrgId(vars, orgId) {
  if (!orgId) return vars;
  const id = String(orgId);
  vars.organization_id = vars.organization_id || id;
  vars.organizationId = vars.organizationId || id;
  if (!vars.orgId || isSfOrgId(id)) vars.orgId = vars.orgId || id;
  return vars;
}

function commerceCfg(project) {
  return (project && project.integrationConfig && project.integrationConfig.commerce) || {};
}

function isSfccProject(project) {
  const kind = String((project && project.orgKind) || ((project && project.integrationConfig) || {}).orgKind || '');
  const cc = commerceCfg(project);
  return kind.startsWith('sfcc') || Boolean(cc.enabled || cc.orgId || cc.host || cc.shortCode);
}

/** Map Commerce Cloud realm/org ID onto {{organization_id}} / {{organizationId}} / {{ccOrgId}}. */
function applyCommerceOrg(vars, project) {
  if (!vars) return vars;
  const cc = commerceCfg(project);
  const fromVars = vars.ccOrgId
    || (vars.orgId && !isSfOrgId(vars.orgId) ? vars.orgId : '')
    || (vars.organization_id && !isSfOrgId(vars.organization_id) ? vars.organization_id : '')
    || (vars.organizationId && !isSfOrgId(vars.organizationId) ? vars.organizationId : '');
  const commerceId = cc.orgId || fromVars;
  if (!commerceId) return vars;
  vars.ccOrgId = vars.ccOrgId || commerceId;
  const preferCommerce = isSfccProject(project);
  if (!vars.organization_id || (preferCommerce && isSfOrgId(vars.organization_id))) vars.organization_id = commerceId;
  if (!vars.organizationId || (preferCommerce && isSfOrgId(vars.organizationId))) vars.organizationId = commerceId;
  return vars;
}

function present(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/**
 * Keep Postman SFCC names working: {{siteId}} stays PCL (do not strip it), and
 * fill the usual aliases (site_id / ocapi_site / short_code / HOST / version_2 /
 * pcl-client-id* / api-gw-host) from each other or from Connections.
 */
function applyCommerceAliases(vars, project) {
  if (!vars) return vars;
  const cc = commerceCfg(project);
  const http = (project && project.integrationConfig && project.integrationConfig.http) || {};
  const site = [vars.siteId, vars.ccSiteId, vars.ocapi_site, vars.site_id, cc.siteId].find(present);
  if (site) {
    // SFCC collections use {{siteId}} for the site name (PCL). Keep it; also mirror onto ccSiteId for OCAPI templates.
    if (!present(vars.siteId)) vars.siteId = site;
    if (!present(vars.ccSiteId)) vars.ccSiteId = site;
    if (!present(vars.ocapi_site)) vars.ocapi_site = site;
    if (!present(vars.site_id)) vars.site_id = site;
  }
  const short = [vars.shortCode, vars.ccShortCode, vars.short_code, cc.shortCode].find(present);
  if (short) {
    if (!present(vars.shortCode)) vars.shortCode = short;
    if (!present(vars.ccShortCode)) vars.ccShortCode = short;
    if (!present(vars.short_code)) vars.short_code = short;
  }
  // Postman is case-sensitive; environments often ship `host` while requests use {{HOST}}.
  if (!present(vars.HOST) && present(vars.host)) vars.HOST = vars.host;
  if (!present(vars.host) && present(vars.HOST)) vars.host = vars.HOST;

  // SCAPI baskets often use {{version_2}} while the env only has {{version}}.
  if (!present(vars.version_2) && present(vars.version)) vars.version_2 = vars.version;
  if (!present(vars.version) && present(vars.version_2)) vars.version = vars.version_2;

  // Princess / SFCC collections: c_pcl-client-id vs pcl-client-id vs pcl-client-id-sandbox.
  const pcl = [
    vars['pcl-client-id-sandbox'], vars['pcl-client-id'], vars['c_pcl-client-id'],
    vars.pcl_client_id, vars.client_id, vars.public_client_id,
  ].find(present);
  if (pcl) {
    if (!present(vars['pcl-client-id'])) vars['pcl-client-id'] = pcl;
    if (!present(vars['pcl-client-id-sandbox'])) vars['pcl-client-id-sandbox'] = pcl;
    if (!present(vars['c_pcl-client-id'])) vars['c_pcl-client-id'] = pcl;
  }

  const gw = [vars['api-gw-host'], vars.apiGwHost, vars.httpBaseUrl, http.baseUrl].find(present);
  if (gw) {
    const clean = String(gw).replace(/\/$/, '');
    if (!present(vars['api-gw-host'])) vars['api-gw-host'] = clean;
    if (!present(vars.httpBaseUrl)) vars.httpBaseUrl = clean;
  }

  expandNestedVars(vars);
  return vars;
}

/** Resolve nested templates inside values (host = https://{{shortCode}}.api… → absolute URL). */
function expandNestedVars(vars) {
  if (!vars) return vars;
  const { interpolate } = require('../lib/template');
  for (let pass = 0; pass < 5; pass++) {
    let changed = false;
    for (const [key, value] of Object.entries(vars)) {
      if (typeof value !== 'string' || !/\{\{[^}]+\}\}/.test(value)) continue;
      const missing = new Set();
      const next = interpolate(value, vars, missing);
      if (typeof next === 'string' && next !== value && ![...missing].some((m) => m === key)) {
        vars[key] = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return vars;
}

function seedFromProject(project, extras = {}) {
  const userVars = { ...(((project.testDataConfig || {}).variables) || {}) };
  const det = (project.integrationConfig && project.integrationConfig.salesforceDetection) || {};
  const pm = (project.integrationConfig && project.integrationConfig.postman) || {};
  const pmVars = pm.variables && typeof pm.variables === 'object' ? pm.variables : {};
  const colVars = extras.collectionVars && typeof extras.collectionVars === 'object' ? extras.collectionVars : {};
  const envVars = extras.environmentVars && typeof extras.environmentVars === 'object' ? extras.environmentVars : {};
  const vars = { ...pmVars, ...colVars, ...userVars, ...envVars };
  const orgId = vars.organization_id || vars.organizationId
    || (isSfOrgId(vars.orgId) ? vars.orgId : '')
    || det.orgId || '';
  applyOrgId(vars, orgId);
  applyCommerceOrg(vars, project);
  applyCommerceAliases(vars, project);
  if (project.mode === 'demo' && !vars.organization_id) {
    applyOrgId(vars, isSfccProject(project) ? DEMO_CC_ORG_ID : DEMO_ORG_ID);
    if (isSfccProject(project)) applyCommerceOrg(vars, project);
  }
  const http = (project.integrationConfig && project.integrationConfig.http) || {};
  if (http.baseUrl && !vars.httpBaseUrl) vars.httpBaseUrl = String(http.baseUrl).replace(/\/$/, '');
  applyCommerceAliases(vars, project);
  seedCommerceCredFallbacks(vars, project);
  expandNestedVars(vars);
  return vars;
}

/** When Postman left private_client_* as description text, use SFCC_* from Connections / .env. */
function seedCommerceCredFallbacks(vars, project) {
  if (!vars || !project) return vars;
  try {
    const { commerceCredentials, isUsableCredential } = require('../config');
    const ref = ((project.integrationConfig || {}).commerce || {}).credentialRef || project.credentialRef;
    const creds = commerceCredentials(ref);
    if (!creds) return vars;
    const usable = (v) => isUsableCredential(v);
    if (!usable(vars.private_client_id) && usable(creds.clientId)) vars.private_client_id = creds.clientId;
    if (!usable(vars.private_client_secret) && usable(creds.clientSecret)) vars.private_client_secret = creds.clientSecret;
    if (!usable(vars.username) && usable(creds.clientId)) vars.username = creds.clientId;
    if (!usable(vars.password) && usable(creds.clientSecret)) vars.password = creds.clientSecret;
    if (!usable(vars.client_id) && usable(creds.clientId)) vars.client_id = creds.clientId;
  } catch { /* config optional under tests */ }
  return vars;
}

async function seedOrgFromSalesforce(vars, sf) {
  if (vars.organization_id) return vars;
  if (!sf || !sf.available) return vars;
  try {
    if (typeof sf.orgDisplay === 'function') {
      const d = await sf.orgDisplay();
      if (d && d.orgId) applyOrgId(vars, d.orgId);
    }
  } catch { /* identity is optional; tests still run with collection vars */ }
  return vars;
}

function knownFallback(name, vars, project) {
  if (vars[name] !== undefined && vars[name] !== '') return vars[name];
  const cc = commerceCfg(project);
  const commerceId = cc.orgId || vars.ccOrgId || (!isSfOrgId(vars.orgId) ? vars.orgId : '');
  const orgAlias = vars.organizationId || vars.organization_id || (isSfOrgId(vars.orgId) ? vars.orgId : '') || commerceId;
  const http = (project && project.integrationConfig && project.integrationConfig.http) || {};
  const site = [vars.siteId, vars.ccSiteId, vars.ocapi_site, vars.site_id, cc.siteId].find(present) || '';
  const short = [vars.shortCode, vars.ccShortCode, vars.short_code, cc.shortCode].find(present) || '';
  const pcl = [
    vars['pcl-client-id-sandbox'], vars['pcl-client-id'], vars['c_pcl-client-id'],
    vars.client_id, vars.public_client_id,
  ].find(present) || '';
  const gw = [vars['api-gw-host'], vars.httpBaseUrl, http.baseUrl].find(present) || '';
  const hostVal = vars.HOST || vars.host || '';
  const aliases = {
    organization_id: orgAlias,
    organizationId: orgAlias,
    orgId: vars.organization_id || vars.organizationId || vars.orgId || commerceId,
    ccOrgId: vars.ccOrgId || commerceId || vars.organization_id || vars.organizationId,
    siteId: site,
    site_id: site,
    ocapi_site: site,
    ccSiteId: site,
    shortCode: short,
    short_code: short,
    ccShortCode: short,
    host: hostVal,
    HOST: hostVal,
    version: vars.version || vars.version_2 || '',
    version_2: vars.version_2 || vars.version || '',
    'pcl-client-id': pcl,
    'pcl-client-id-sandbox': pcl,
    'c_pcl-client-id': pcl,
    'api-gw-host': gw ? String(gw).replace(/\/$/, '') : '',
    baseUrl: vars.httpBaseUrl || vars.instanceUrl,
    instanceUrl: vars.instanceUrl || vars.baseUrl,
    httpBaseUrl: vars.httpBaseUrl || (http.baseUrl ? String(http.baseUrl).replace(/\/$/, '') : ''),
    apiVersion: project && project.apiVersion,
  };
  if (aliases[name]) return aliases[name];
  // Case-only mismatch (host vs HOST) — Postman is case-sensitive, environments often are not.
  if (vars[name] === undefined) {
    const hit = Object.keys(vars).find((k) => k.toLowerCase() === String(name).toLowerCase() && present(vars[k]));
    if (hit) return vars[hit];
  }
  return undefined;
}

async function seedAuthVars(vars, project, sf) {
  const { httpCredentials } = require('../config');
  const ref = ((project.integrationConfig || {}).http || {}).credentialRef || project.credentialRef;
  const creds = httpCredentials(ref);
  if (creds && creds.token) {
    vars.httpToken = creds.token;
    vars.bearerToken = vars.bearerToken || creds.token;
    if (!vars.token) vars.token = creds.token;
  }
  if (creds && creds.baseUrl && !vars.httpBaseUrl) vars.httpBaseUrl = String(creds.baseUrl).replace(/\/$/, '');
  try {
    if (sf && sf.available && typeof sf.token === 'function') {
      const t = await sf.token();
      if (t && t.accessToken) vars.accessToken = t.accessToken;
    }
  } catch { /* Salesforce token is optional for frontend HTTP */ }
  if (!vars.accessToken && creds && creds.token) vars.accessToken = creds.token;
  return vars;
}

module.exports = {
  applyOrgId, applyCommerceOrg, applyCommerceAliases, expandNestedVars, seedFromProject, seedOrgFromSalesforce, seedAuthVars, knownFallback,
  isSfOrgId, DEMO_ORG_ID, DEMO_CC_ORG_ID,
};
