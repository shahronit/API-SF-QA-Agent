'use strict';
/**
 * Tiny HTTP client for the Salesforce API QA Platform REST API.
 * Used only by the MCP server — no npm dependencies.
 */
const DEFAULT_BASE = process.env.QA_PLATFORM_URL || process.env.SF_QA_MCP_BASE_URL || 'http://127.0.0.1:4317';

function baseUrl() {
  return String(DEFAULT_BASE).replace(/\/$/, '');
}

async function api(method, path, { query, body, projectId } = {}) {
  const u = new URL(path.startsWith('http') ? path : `${baseUrl()}${path.startsWith('/') ? path : `/${path}`}`);
  const q = { ...(query || {}) };
  if (projectId && !q.projectId) q.projectId = projectId;
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    u.searchParams.set(k, String(v));
  }
  const headers = { Accept: 'application/json' };
  if (process.env.APP_USER) headers['X-Forwarded-User'] = process.env.APP_USER;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(u, { method, headers, body: payload, signal: AbortSignal.timeout(Number(process.env.QA_MCP_TIMEOUT_MS || 120000)) });
  } catch (e) {
    const err = new Error(`Cannot reach QA platform at ${baseUrl()}: ${e.message}. Start it with \`npm start\` in the repo root.`);
    err.code = 'PLATFORM_UNREACHABLE';
    throw err;
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = (data && (data.error || data.title || data.message)) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

module.exports = { api, baseUrl };
