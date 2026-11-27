'use strict';
/**
 * "Test this" — the one-sentence path on the home screen.
 *
 * Design rules:
 *  - Endpoints come only from what is written: `METHOD /path` lines in a Jira
 *    ticket or shared file, OpenAPI paths, or Postman requests. A call that is
 *    absent from the source is never produced.
 *  - Each written endpoint gets exactly one functional check (expected success
 *    status). Everything produced here stays labelled ASSUMED.
 *  - A plain sentence is matched to endpoints already stored on the project.
 *    When the words do not match a stored endpoint, the caller reports which
 *    words are missing.
 */
const { parse: parseContract, listOperations, requestSchema } = require('./contracts');
const { exampleFromSchema } = require('./endpoints');

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'];
const SUCCESS = [200, 201, 202, 204];
const STORY_KEY_RX = /\b([A-Z][A-Z0-9_]+-\d+)\b/;
const TEST_ID_RX = /\bTC-\d+\b/g;

const WRITTEN_RX = /(?:^|[^A-Za-z])(GET|POST|PUT|PATCH|DELETE|HEAD)(?:\s+\|?\s*|\s*\|\s*)[`'"*_]*((?:https?:\/\/|\{\{[\w.-]+\}\}|\/)[^\s`'"<>|,;)\]]*)/gi;
const BARE_URL_RX = /\bhttps?:\/\/[^\s`'"<>|,;)\]]+/gi;
const STATUS_RX = /(?:returns?|responds?(?:\s+with)?|status(?:\s+code)?|expect(?:s|ed)?|should\s+be|HTTP|→|->|=>)\s*:?\s*`?([1-5]\d\d)\b/i;
const TABLE_STATUS_RX = /\|\s*`?([1-5]\d\d)`?\s*(?:\||$)/;

/** Words that describe the request to test rather than the API being tested. */
const STOP = new Set(`test tests testing check checks verify validate run execute try the a an api apis endpoint endpoints call calls request requests
  please that this these those it is are was be works work working for of to and or in on with from i we want need needs should can could you me my our
  if does do make sure just now again service functionality feature response returns return successfully success correctly properly whether how
  all every everything each stored saved existing file ticket story jira doc document attached shared collection spec`.split(/\s+/).filter(Boolean));

const VERBS = {
  GET: ['get', 'fetch', 'read', 'retrieve', 'list', 'search', 'view', 'show', 'load', 'find', 'lookup'],
  POST: ['create', 'add', 'post', 'submit', 'register', 'place', 'insert', 'new'],
  PUT: ['update', 'edit', 'change', 'modify', 'put', 'replace'],
  PATCH: ['update', 'edit', 'change', 'modify', 'patch'],
  DELETE: ['delete', 'remove', 'cancel'],
};

const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** Lower-cased word list: camelCase split, punctuation dropped, plural folded. */
function words(text) {
  return String(text || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w))
    .map(stem);
}

function cleanPath(raw) {
  let p = String(raw || '').replace(/[.,:;*_'"`)\]]+$/, '');
  const open = (p.match(/\{\{/g) || []).length;
  let close = (p.match(/\}\}/g) || []).length;
  while (close > open && p.endsWith('}')) {
    p = p.replace(/\}\}?$/, '');
    close = (p.match(/\}\}/g) || []).length;
  }
  p = p.replace(/(?<!\{)\{([A-Za-z_]\w*)\}(?!\})/g, '{{$1}}').replace(/\/:([A-Za-z_]\w*)/g, '/{{$1}}');
  return p.replace(/[.,:;]+$/, '');
}

function splitQuery(path) {
  const i = path.indexOf('?');
  if (i < 0) return { path, query: {} };
  const query = {};
  for (const pair of path.slice(i + 1).split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const k = eq < 0 ? pair : pair.slice(0, eq);
    const v = eq < 0 ? '' : pair.slice(eq + 1);
    try { query[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')); } catch { query[k] = v; }
  }
  return { path: path.slice(0, i), query };
}

/** First balanced JSON object that starts a line inside `segment`. */
function firstJsonObject(segment) {
  const text = String(segment || '');
  const start = text.search(/(^|\n)[ \t]*\{/);
  if (start < 0) return null;
  const from = text.indexOf('{', start);
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          const v = JSON.parse(text.slice(from, i + 1));
          return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
        } catch { return null; }
      }
    }
  }
  return null;
}

function writtenName(before) {
  const name = String(before || '').replace(/[#*|>`_~[\]{}]+/g, ' ').replace(/^[\s\-–—:.\d)]+/, '').replace(/[\s\-–—:(]+$/, '').replace(/\s+/g, ' ').trim();
  return name.length >= 3 && name.length <= 80 && /[A-Za-z]{3}/.test(name) ? name : '';
}

/**
 * Endpoints written in free text as `METHOD /path`, `METHOD https://…` or `METHOD {{var}}/path`.
 * @returns {Array<{method, path, query, name, expectedStatus, body, source}>}
 */
function extractWritten(text, { bareUrls = false } = {}) {
  const src = String(text || '');
  const hits = [];
  WRITTEN_RX.lastIndex = 0;
  let m;
  while ((m = WRITTEN_RX.exec(src))) {
    const method = m[1].toUpperCase();
    const methodAt = m.index + m[0].toUpperCase().indexOf(method);
    hits.push({ method, raw: m[2], methodAt, end: m.index + m[0].length });
  }
  if (bareUrls) {
    BARE_URL_RX.lastIndex = 0;
    while ((m = BARE_URL_RX.exec(src))) {
      const at = m.index;
      if (hits.some((x) => at >= x.methodAt && at < x.end)) continue;
      hits.push({ method: 'GET', raw: m[0], methodAt: at, end: at + m[0].length, bare: true });
    }
    hits.sort((a, b) => a.methodAt - b.methodAt);
  }
  const out = [];
  const seen = new Set();
  hits.forEach((hit, i) => {
    const cleaned = cleanPath(hit.raw);
    if (!cleaned || cleaned === '/' || cleaned.length < 2) return;
    const { path, query } = splitQuery(cleaned);
    const key = `${hit.method} ${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    const lineStart = src.lastIndexOf('\n', hit.methodAt - 1) + 1;
    const lineEndRaw = src.indexOf('\n', hit.end);
    const lineEnd = lineEndRaw < 0 ? src.length : lineEndRaw;
    const rest = src.slice(hit.end, lineEnd);
    const st = rest.match(STATUS_RX) || rest.match(TABLE_STATUS_RX);
    const written = st ? Number(st[1]) : null;
    const next = hits[i + 1] ? hits[i + 1].methodAt : src.length;
    const body = ['POST', 'PUT', 'PATCH'].includes(hit.method) ? firstJsonObject(src.slice(lineEnd, Math.min(next, lineEnd + 6000))) : null;
    out.push({
      method: hit.method, path, query,
      name: hit.bare ? '' : writtenName(src.slice(lineStart, hit.methodAt)),
      expectedStatus: written && written >= 200 && written < 400 ? written : null,
      body, source: 'text',
    });
  });
  return out;
}

function openApiBase(spec, kind) {
  if (kind === 'swagger') {
    const basePath = String(spec.basePath || '').replace(/\/$/, '');
    if (spec.host) return `${(spec.schemes && spec.schemes[0]) || 'https'}://${spec.host}${basePath}`;
    return basePath;
  }
  const url = String((((spec.servers || [])[0]) || {}).url || '').replace(/\/$/, '');
  if (!url || url === '/') return '';
  return url.replace(/(?<!\{)\{([A-Za-z_]\w*)\}(?!\})/g, '{{$1}}');
}

/** Operations written in an OpenAPI 3 / Swagger 2 document (JSON or YAML text, or a parsed object). */
function extractOpenApi(specOrText) {
  const { spec, kind } = parseContract(specOrText);
  if (kind === 'jsonschema') return [];
  const base = openApiBase(spec, kind);
  const out = [];
  for (const op of listOperations(spec, kind)) {
    const rawOp = ((spec.paths || {})[op.path] || {})[String(op.method).toLowerCase()] || {};
    const declared = Object.keys(rawOp.responses || {}).map(Number).filter((n) => n >= 200 && n < 300);
    const schema = requestSchema(kind, rawOp);
    const sample = schema ? exampleFromSchema(schema) : null;
    out.push({
      method: op.method,
      path: `${base}${cleanPath(op.path)}`,
      query: {},
      name: String(rawOp.summary || rawOp.operationId || '').trim().slice(0, 80),
      expectedStatus: declared.length === 1 ? declared[0] : null,
      successStatus: declared.length > 1 ? declared : null,
      body: sample && typeof sample === 'object' && !Array.isArray(sample) && Object.keys(sample).length ? sample : null,
      source: 'openapi',
    });
  }
  return out;
}

/** 'postman' | 'environment' | 'openapi' | 'text' | 'binary' */
function detectFileKind(content) {
  const s = String(content || '');
  if (s.includes('\u0000')) return 'binary';
  const t = s.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const j = JSON.parse(t);
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const col = j.collection && (j.collection.info || j.collection.item) ? j.collection : j;
        if ((col.info && Array.isArray(col.item)) || Array.isArray(j.collections) || (Array.isArray(col.requests) && (col.folders || col.name))) return 'postman';
        if (j.openapi || j.swagger || (j.paths && typeof j.paths === 'object')) return 'openapi';
        if (Array.isArray(j.values) && (j.name || j._postman_variable_scope)) return 'environment';
      }
    } catch { /* plain text that happens to start with a brace */ }
  }
  if (/^\s*(openapi|swagger)\s*:/m.test(s) && /^\s*paths\s*:/m.test(s)) return 'openapi';
  return 'text';
}

function apiTypeFor(path) {
  const { isCommerceRequest } = require('../connectors');
  if (isCommerceRequest({ path })) return /\/dw\/(shop|data)\//.test(path) ? 'OCAPI' : 'SCAPI';
  if (/\/services\/apexrest\//i.test(path)) return 'Apex REST';
  if (/\/services\/data\/|^\/(sobjects|query|queryAll|composite|limits|tooling)\b/i.test(path) && !/^https?:\/\/(?![^/]*(salesforce|force)\.com)/i.test(path)) return 'REST';
  return 'HTTP';
}

/**
 * One functional test draft for one written endpoint.
 * @param {object} ep       endpoint from extractWritten / extractOpenApi
 * @param {object} opts     { origin: 'Jira ticket ABC-1' | file name, sourceTag: 'jira' | 'file' | 'sentence' | 'catalog' }
 */
function draftFor(ep, { origin = 'the request typed on the home screen', sourceTag = 'sentence' } = {}) {
  const expected = ep.expectedStatus
    ? { type: 'status', op: 'eq', expected: ep.expectedStatus }
    : { type: 'status', op: 'in', expected: ep.successStatus || SUCCESS };
  const call = `${ep.method} ${ep.path}`;
  return {
    title: (ep.name ? `${ep.name} — ${call}` : call).slice(0, 200),
    description: `Written in ${origin}. One functional check: the call answers with ${ep.expectedStatus ? `HTTP ${ep.expectedStatus}` : 'a success status'}.`,
    apiType: apiTypeFor(ep.path),
    method: ep.method,
    endpoint: ep.path,
    auth: ep.auth || 'default',
    headers: ep.headers && typeof ep.headers === 'object' && !Array.isArray(ep.headers) ? ep.headers : {},
    query: ep.query || {},
    body: ep.body || null,
    bodyRaw: null,
    assertions: [expected],
    extract: [],
    testType: 'Functional',
    tags: ['simple-test', `source:${sourceTag}`],
    ...(ep.extra && typeof ep.extra === 'object' ? { extra: ep.extra } : {}),
  };
}

function haystack(t) {
  const extra = t.extra || {};
  const folders = (t.tags || []).filter((x) => /^folder:/.test(String(x))).map((x) => String(x).slice(7));
  return new Set(words([t.title, t.name, t.endpoint || t.path, extra.folder, extra.collectionName, ...folders, t.object, t.storyKey, ...(t.keywords || [])].filter(Boolean).join(' ')));
}

/**
 * Match a plain sentence to stored tests / catalog endpoints.
 * @param {string} text
 * @param {Array} candidates rows with { id, title, method, endpoint, tags, extra, object, storyKey }
 * @returns {{ matches: Array, tokens: string[], missing: string[], suggestions: Array, all: boolean }}
 */
function matchSentence(text, candidates) {
  const raw = String(text || '');
  const tokens = [...new Set(words(raw.replace(STORY_KEY_RX, ' ')).filter((w) => !STOP.has(w)))];
  const wantsAll = /\b(all|every|everything)\b/i.test(raw);
  const list = candidates || [];
  if (!tokens.length) {
    return { matches: wantsAll ? list : [], tokens, missing: [], suggestions: [], all: wantsAll };
  }
  const scored = list.map((t) => {
    const hay = haystack(t);
    const method = String(t.method || '').toUpperCase();
    const hit = tokens.filter((w) => hay.has(w) || (VERBS[method] || []).includes(w));
    // A verb alone ("get", "create") says nothing about which API is meant.
    const named = hit.some((w) => hay.has(w));
    return { t, hit, score: named ? hit.length / tokens.length : 0 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const best = scored.length ? scored[0].score : 0;
  const enough = best === 1 || (best >= 0.6 && tokens.length >= 3);
  if (enough) {
    return { matches: scored.filter((x) => x.score === best).map((x) => x.t), tokens, missing: [], suggestions: [], all: false };
  }
  const top = scored[0];
  return {
    matches: [], tokens,
    missing: top ? tokens.filter((w) => !top.hit.includes(w)) : tokens,
    suggestions: scored.slice(0, 5).map((x) => x.t),
    all: false,
  };
}

module.exports = {
  METHODS, SUCCESS, STORY_KEY_RX, TEST_ID_RX,
  extractWritten, extractOpenApi, detectFileKind, draftFor, apiTypeFor, matchSentence, words, firstJsonObject,
};
