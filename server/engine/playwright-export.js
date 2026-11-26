'use strict';
/**
 * Playwright export: one self-contained @playwright/test API spec for a set of saved tests.
 *
 * The spec carries the tests as data (CASES) plus a small runner, and reuses this platform's
 * own comparison and JSONPath functions so a downloaded script agrees with in-app results.
 * Values come from QA_* environment variables or a Postman environment file (QA_ENV_FILE).
 * Passwords, tokens and logins of the environment are never written into the file.
 */
const { maskDeep } = require('../lib/mask');
const { parsePath, walkPath, getPath, typeOf } = require('../lib/template');
const { deepEqual, compare } = require('./assertions');
const envs = require('./environments');
const postman = require('./postman');

function envName(key) {
  return `QA_${String(key).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()}`;
}

/** Auth stored on a test, with every password / token as a {{variable}} reference. */
function authConfig(tc) {
  const a = (tc.extra || {}).auth;
  const type = String((a && a.type) || '').toLowerCase();
  const ref = (value, name) => (/\{\{[^}]+\}\}/.test(String(value || '')) ? String(value) : `{{${name}}}`);
  if (type === 'basic') return { type, username: String(a.username || a.user || '{{username}}'), password: ref(a.password || a.pass, 'password') };
  if (type === 'bearer') return { type, token: ref(a.token, 'accessToken') };
  if (type === 'apikey') return { type, key: String(a.key || 'X-API-Key'), value: ref(a.value || a.apiKey, 'apiKey'), in: String(a.in || a.addTo || 'header').toLowerCase() };
  if (type === 'noauth') return { type };
  return null;
}

function formRows(tc) {
  const x = tc.extra || {};
  const list = x.urlencoded || x.formData || x.form;
  if (Array.isArray(list) && list.length) {
    return list.filter((r) => r && r.key && !r.disabled && r.type !== 'file').map((r) => [r.key, r.value == null ? '' : String(r.value)]);
  }
  return Object.entries(tc.body && typeof tc.body === 'object' ? tc.body : {}).map(([k, v]) => [k, v == null ? '' : String(v)]);
}

function caseFor(tc) {
  const { isHttpRequest } = require('../connectors');
  const x = tc.extra || {};
  const mode = String(x.bodyMode || '').toLowerCase();
  const out = {
    id: tc.id,
    title: tc.title,
    method: String(tc.method || 'GET').toUpperCase(),
    url: postman.requestUrlFor(tc),
    query: tc.query || {},
    headers: tc.headers || {},
    auth: tc.auth || 'default',
    bearerFrom: isHttpRequest(tc) ? ['httpToken', 'bearerToken', 'accessToken', 'token'] : ['accessToken'],
    assertions: (tc.assertions || []).filter((a) => a.type !== 'schema'),
    extract: tc.extract || [],
  };
  const stored = authConfig(tc);
  if (stored) out.authConfig = stored;
  if (!['GET', 'HEAD'].includes(out.method)) {
    if (/urlencoded/.test(mode)) out.form = formRows(tc);
    else if (/^(formdata|form-data|multipart)$/.test(mode)) out.multipart = formRows(tc);
    else if (mode === 'graphql' && x.graphql && typeof x.graphql === 'object') out.body = { query: x.graphql.query, variables: x.graphql.variables };
    else if (tc.bodyRaw) out.bodyRaw = tc.bodyRaw;
    else if (tc.body !== undefined && tc.body !== null) out.body = tc.body;
  }
  const skipped = [];
  if ((tc.assertions || []).some((a) => a.type === 'schema')) skipped.push('JSON schema check');
  if (tc.sfValidation) skipped.push('Salesforce record validation');
  if (skipped.length) out.notExported = skipped;
  if (tc.storyKey) out.story = tc.storyKey;
  return out;
}

/** Variable names used anywhere in the cases ({{name}}), without dynamic ($…) and request (req.…) values. */
function referenced(cases) {
  const names = new Set();
  const rx = /\{\{\s*([^{}]+?)\s*\}\}/g;
  let m;
  const text = JSON.stringify(cases);
  while ((m = rx.exec(text))) {
    const name = m[1];
    if (!name.startsWith('$') && !name.startsWith('req.')) names.add(name.split('.')[0]);
  }
  for (const c of cases) for (const k of c.bearerFrom || []) names.add(k);
  return names;
}

/** Runner inside the generated file. Written as real functions so it is linted and tested with the platform. */
/* eslint-disable no-undef */
function runtime() {
  const SELF = { vars: null };
  const STATE_FILE = path.join(os.tmpdir(), `qa-playwright-vars-${process.ppid}.json`);
  const envName = (key) => `QA_${String(key).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase()}`;

  function loadVars() {
    if (SELF.vars) return SELF.vars;
    const out = { ...DEFAULTS };
    for (const k of PRIVATE) if (!(k in out)) out[k] = '';
    if (process.env.QA_ENV_FILE) {
      const doc = JSON.parse(fs.readFileSync(process.env.QA_ENV_FILE, 'utf8'));
      for (const v of (doc.values || doc.variable || [])) {
        if (v && v.key && v.enabled !== false && v.value !== undefined && v.value !== null && v.value !== '') out[v.key] = String(v.value);
      }
    }
    for (const k of Object.keys(out)) {
      const fromEnv = process.env[envName(k)];
      if (fromEnv !== undefined && fromEnv !== '') out[k] = fromEnv;
    }
    // Values captured by earlier tests survive a worker restart after a failed test.
    try { Object.assign(out, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))); } catch { /* first test of the run */ }
    SELF.vars = out;
    return out;
  }

  function remember(name, value) {
    SELF.vars[name] = value;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* new file */ }
    saved[name] = value;
    fs.writeFileSync(STATE_FILE, JSON.stringify(saved));
  }

  function dynamic(name) {
    const hex = (n) => crypto.randomBytes(n).toString('hex');
    if (name === '$uuid' || name === '$guid') return crypto.randomUUID();
    if (name === '$timestamp') return String(Math.floor(Date.now() / 1000));
    if (name === '$isoTimestamp') return new Date().toISOString();
    if (name === '$today') return new Date().toISOString().slice(0, 10);
    if (name === '$randomInt') return String(Math.floor(Math.random() * 100000));
    if (name === '$randomEmail') return `qa.${hex(4)}@example.com`;
    if (name === '$randomPhone') return `+1555${String(Math.floor(Math.random() * 9000000) + 1000000)}`;
    if (name === '$randomName') return `QA ${hex(3)}`;
    let m = name.match(/^\$randomString:(\d{1,6})$/);
    if (m) {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
      let s = '';
      for (let i = 0; i < Number(m[1]); i++) s += alphabet[i % alphabet.length];
      return s;
    }
    m = name.match(/^\$repeat:(.):(\d{1,6})$/);
    if (m) return m[1].repeat(Number(m[2]));
    return undefined;
  }

  function lookup(name, vars) {
    if (name.startsWith('$')) return dynamic(name);
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name] === '' ? undefined : vars[name];
    if (name.includes('.')) {
      const [head, ...rest] = name.split('.');
      if (Object.prototype.hasOwnProperty.call(vars, head)) {
        try { return getPath(vars[head], `$.${rest.join('.')}`); } catch { return undefined; }
      }
    }
    return undefined;
  }

  /** Replace {{name}} in strings, arrays and objects. Unset names are collected in `missing`. */
  function fill(value, vars, missing, depth = 0) {
    if (typeof value === 'string') {
      const whole = value.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
      if (whole) {
        const v = lookup(whole[1], vars);
        if (v === undefined) { missing.add(whole[1]); return value; }
        return typeof v === 'string' && depth < 5 ? fill(v, vars, missing, depth + 1) : v;
      }
      const out = value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (all, name) => {
        const v = lookup(name, vars);
        if (v === undefined) { missing.add(name); return all; }
        return typeof v === 'object' ? JSON.stringify(v) : String(v);
      });
      return out !== value && depth < 5 && /\{\{/.test(out) ? fill(out, vars, new Set(), depth + 1) : out;
    }
    if (Array.isArray(value)) return value.map((v) => fill(v, vars, missing, depth));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = fill(v, vars, missing, depth);
      return out;
    }
    return value;
  }

  const hasHeader = (headers, name) => Object.keys(headers).some((h) => h.toLowerCase() === name.toLowerCase());

  function applyAuth(tc, headers, query, vars, missing) {
    if (tc.auth === 'none') return;
    if (tc.auth === 'invalid') { headers.Authorization = 'Bearer INVALID_TOKEN_NEGATIVE_TEST'; return; }
    if (tc.auth === 'lowpriv') { headers.Authorization = `Bearer ${fill('{{lowPrivAccessToken}}', vars, missing)}`; return; }
    const a = tc.authConfig;
    if (a && a.type === 'noauth') return;
    if (a && a.type === 'basic') {
      const user = fill(a.username, vars, missing);
      const pass = fill(a.password, vars, missing);
      headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
      return;
    }
    if (a && a.type === 'bearer') { headers.Authorization = `Bearer ${fill(a.token, vars, missing)}`; return; }
    if (a && a.type === 'apikey') {
      const value = fill(a.value, vars, missing);
      if (a.in === 'query') query[a.key] = value; else headers[a.key] = value;
      return;
    }
    if (hasHeader(headers, 'authorization')) return;
    const name = (tc.bearerFrom || []).find((k) => vars[k]);
    if (name) headers.Authorization = `Bearer ${vars[name]}`;
  }

  function csv(text) {
    const rows = []; let row = []; let cell = ''; let quoted = false;
    const t = String(text || '');
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (quoted) {
        if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && t[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    const filled = rows.filter((r) => r.some((c) => c.trim() !== ''));
    const header = (filled.shift() || []).map((c) => c.trim());
    return { header, records: filled.map((r) => Object.fromEntries(header.map((k, j) => [k, r[j] === undefined ? '' : r[j]]))) };
  }

  function actualFor(a, res) {
    switch (a.type) {
      case 'status': return res.status;
      case 'jsonpath': return typeof res.body === 'object' && res.body !== null ? getPath(res.body, a.path) : (a.path === '$' ? res.text : undefined);
      case 'header': {
        const key = Object.keys(res.headers).find((h) => h.toLowerCase() === String(a.name).toLowerCase());
        return key ? res.headers[key] : undefined;
      }
      case 'responseTime': return res.timeMs;
      case 'sfError': return Array.isArray(res.body) && res.body[0] ? (res.body[0].errorCode || res.body[0].statusCode || null) : null;
      case 'bodyContains': return res.text;
      case 'csv': {
        const parsed = csv(res.text);
        const p = String(a.path || 'rows');
        if (p === 'rows') return parsed.records.length;
        if (p === 'header') return parsed.header;
        return parsed.records.map((r) => r[p.replace(/^column:/, '')]);
      }
      default: throw new Error(`Unknown assertion type "${a.type}"`);
    }
  }

  function label(a) {
    if (a.label) return a.label;
    const what = a.type === 'jsonpath' || a.type === 'csv' ? `${a.type} ${a.path}` : a.type === 'header' ? `header ${a.name}` : a.type;
    return `${what} ${a.op || ''} ${a.expected === undefined ? '' : JSON.stringify(a.expected)}`.replace(/\s+/g, ' ').trim();
  }

  async function runCase(tc, request, info) {
    const vars = loadVars();
    const missing = new Set();
    const headers = fill(tc.headers || {}, vars, missing);
    const query = fill(tc.query || {}, vars, missing);
    const body = tc.body === undefined ? undefined : fill(tc.body, vars, missing);
    const scope = { ...vars, req: body && typeof body === 'object' ? body : {} };
    const url = fill(tc.url, scope, missing);
    applyAuth(tc, headers, query, scope, missing);
    const options = { method: tc.method, headers, params: query, failOnStatusCode: false };
    if (tc.form) options.form = Object.fromEntries(fill(tc.form, scope, missing));
    else if (tc.multipart) options.multipart = Object.fromEntries(fill(tc.multipart, scope, missing));
    else if (tc.bodyRaw !== undefined) options.data = fill(tc.bodyRaw, scope, missing);
    else if (body !== undefined) options.data = body;

    const unset = [...missing].filter((name) => !name.startsWith('$'));
    test.skip(unset.length > 0, `Not set: ${unset.map((name) => `{{${name}}} (${envName(name)})`).join(', ')}. Set the variable, point QA_ENV_FILE at a Postman environment file, or run the test that captures it.`);
    for (const note of tc.notExported || []) info.annotations.push({ type: 'not exported', description: `${note} runs in the QA platform only.` });

    const started = Date.now();
    const response = await request.fetch(url, options);
    const text = await response.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    const res = { status: response.status(), headers: response.headers(), body: parsed, text, timeMs: Date.now() - started };

    for (const a of fill(tc.assertions || [], scope, new Set())) {
      const op = a.op || (a.type === 'header' ? 'exists' : a.type === 'responseTime' ? 'lt' : 'eq');
      let actual;
      let ok;
      try {
        actual = actualFor(a, res);
        ok = a.type === 'bodyContains' ? String(actual || '').includes(String(a.expected)) : compare(op, actual, a.expected);
      } catch (e) { ok = false; actual = `Assertion error: ${e.message}`; }
      const shown = a.type === 'bodyContains' ? String(actual || '').slice(0, 300) : JSON.stringify(actual === undefined ? 'undefined' : actual).slice(0, 300);
      expect.soft(ok, `${label(a)} (got ${shown}; ${tc.method} ${url} returned HTTP ${res.status})`).toBe(true);
    }
    for (const ex of tc.extract || []) {
      let value;
      try { value = getPath(res.body, ex.path); } catch { value = undefined; }
      if (value !== undefined && value !== null) remember(ex.var, value);
    }
  }

  return { runCase };
}
/* eslint-enable no-undef */

function exportSpec(project, testCases, { runId } = {}) {
  const cases = postman.maskedToVars(maskDeep(testCases.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)).map(caseFor)));
  const used = referenced(cases);

  // Defaults: the active environment and project settings. Private values and values no test uses stay out.
  const defaults = {};
  const priv = new Set();
  for (const v of postman.exportEnvironment(project).values) {
    if (v.enabled === false) continue;
    if (v.type === 'secret' || envs.isPrivate(v.key, v.value)) { priv.add(v.key); continue; }
    if (v.value !== '' && v.value !== undefined && v.value !== null) defaults[v.key] = String(v.value);
  }
  // Values an environment refers to ({{shortCode}} inside host) are needed as well.
  let grew = true;
  while (grew) {
    grew = false;
    for (const k of [...used]) {
      for (const m of String(defaults[k] || '').matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
        if (!used.has(m[1])) { used.add(m[1]); grew = true; }
      }
    }
  }
  const extracted = new Set(testCases.flatMap((t) => (t.extract || []).map((e) => e.var)));
  const keep = (k) => used.has(k);
  const shownDefaults = Object.fromEntries(Object.entries(maskDeep(defaults)).filter(([k]) => keep(k)));
  const privateKeys = [...new Set([...priv].filter(keep).concat([...used].filter((k) => !(k in defaults) && !extracted.has(k))))].sort();

  const title = `${project.name} — API tests (${project.environment})`;
  const file = `${project.id}.api.spec.js`;
  const header = [
    '// @ts-check',
    '/**',
    ` * ${title}`,
    ` * ${cases.length} test${cases.length === 1 ? '' : 's'} exported from the Salesforce API QA Platform on ${new Date().toISOString()}${runId ? ` (run ${runId})` : ''}.`,
    ' *',
    ' * Run:',
    ' *   npm install --save-dev @playwright/test',
    ` *   npx playwright test ${file}`,
    ' *',
    ' * Values:',
    ' *   DEFAULTS below holds the plain settings of the project environment.',
    ' *   Every value can be set with an environment variable named QA_<NAME>, for example',
    privateKeys.length ? ` *   ${privateKeys.slice(0, 4).map((k) => `${envName(k)}`).join(', ')}.` : ' *   QA_BASEURL.',
    ' *   QA_ENV_FILE=<path to a Postman environment JSON> loads a whole environment file.',
    ' *   Passwords, tokens and logins of the environment are read at run time; this file holds none of them.',
    ' */',
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "const crypto = require('node:crypto');",
    "const { test, expect } = require('@playwright/test');",
    '',
  ];
  const engine = [
    '// ── Comparison and JSONPath, identical to the QA platform runner ──',
    typeOf.toString(), parsePath.toString(), walkPath.toString(), getPath.toString(), deepEqual.toString(), compare.toString(),
    '',
    '// ── Runner ──',
    `const { runCase } = (${runtime.toString()})();`,
    '',
  ];
  const data = [
    '// Plain settings. Override any of them with QA_<NAME>.',
    `const DEFAULTS = ${JSON.stringify(shownDefaults, null, 2)};`,
    '',
    '// Read from QA_<NAME> or QA_ENV_FILE at run time. Values captured by earlier tests fill in automatically.',
    `const PRIVATE = ${JSON.stringify(privateKeys)};`,
    '',
    `const CASES = ${JSON.stringify(cases, null, 2)};`,
    '',
  ];
  const tests = [
    `test.describe(${JSON.stringify(title)}, () => {`,
    '  for (const tc of CASES) {',
    // eslint-disable-next-line no-template-curly-in-string
    '    test(`${tc.id} ${tc.title}`, async ({ request }, testInfo) => {',
    '      await runCase(tc, request, testInfo);',
    '    });',
    '  }',
    '});',
    '',
  ];
  return { file, text: [...header, ...data, ...engine, ...tests].join('\n'), tests: cases.length };
}

module.exports = { exportSpec, caseFor, envName };
