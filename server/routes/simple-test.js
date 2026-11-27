'use strict';
/**
 * "Test this": one sentence, a Jira key, or a shared file → saved functional tests → immediate run.
 *
 * Tests come from exactly what is written (see engine/simple-test.js) and are saved as ready,
 * ASSUMED test cases, the same way ad hoc chat tests are. Production writes still need the
 * explicit confirmations from engine/safety.js, and Jira defects are never created here.
 */
const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { repo, get, now, audit, nextId } = require('../db');
const runner = require('../engine/runner');
const postman = require('../engine/postman');
const simple = require('../engine/simple-test');
const { postmanFor } = require('../connectors');
const { prioritise } = require('../engine/priority');
const { checkOperation } = require('../engine/safety');
const { listEndpoints } = require('../engine/endpoints');
const { normalizeCollection, detectHints } = require('../engine/collection-import');
const { applyEnvironmentToProject } = require('../engine/env-apply');
const { looksLikeSecretText } = require('../engine/cli-generator');
const { getProject } = require('./util');
const { refreshStory } = require('./stories');
const { withDependencies } = require('./runs');

const DOC_BODY_MAX = 20000;
const NOT_A_STORY = /^(TC|EX|EP|GEN|COL|PRJ|UTF|ISO|SHA|MD|HTTP|HTTPS|RFC|TLS|SSL|AES|RSA|X|V)-/;
const HOW = 'Add a Jira key, share a file that names it, or write the call as METHOD /path.';

const keyOf = (method, endpoint) => `${String(method || 'GET').toUpperCase()} ${String(endpoint || '').trim()}`.toLowerCase();
const brief = (t, flags = {}) => ({ id: t.id, title: t.title, method: t.method, endpoint: t.endpoint, ...flags });
const runnable = (p) => repo.find('test_cases', "projectId = $p AND status != 'disabled' AND status != 'draft'", { p: p.id }, 'ORDER BY seq');

function storyKeyIn(text) {
  if (text.length > 400) return null;
  const rx = new RegExp(simple.STORY_KEY_RX.source, 'g');
  for (const m of text.matchAll(rx)) if (!NOT_A_STORY.test(m[1])) return m[1];
  return null;
}

/** Keep the shared text in the project's context documents (same store as Connections → documents). */
function saveDoc(p, name, content, user) {
  if (looksLikeSecretText(content)) {
    throw new HttpError(400, `${name} looks like it contains secrets and was not stored.`, { action: 'Remove API keys, tokens and passwords, then share it again.' });
  }
  const body = String(content).slice(0, DOC_BODY_MAX);
  const existing = repo.one('context_docs', 'projectId = $p AND name = $n', { p: p.id, n: name });
  if (existing) {
    repo.update('context_docs', existing.id, { body, updatedAt: now() });
    return existing.id;
  }
  const row = { id: crypto.randomUUID(), projectId: p.id, name, body, filePath: null, createdAt: now(), updatedAt: now() };
  repo.insert('context_docs', row);
  audit('project', 'context-doc.added', { user, projectId: p.id, detail: { id: row.id, name, via: 'test-this' } });
  return row.id;
}

/** One saved functional test per written endpoint; an endpoint that already has one is reused. */
/** A request saved from Try an API for this method and path, so the new test sends the same call. */
function savedRequestFor(p, ep) {
  const method = String(ep.method || 'GET').toUpperCase();
  const path = String(ep.path || '');
  const rows = repo.find('saved_requests', 'projectId = $p AND method = $m', { p: p.id, m: method });
  return rows.find((r) => String(r.path || '') === path) || null;
}

function withSavedRequest(p, ep) {
  if (ep.headers && typeof ep.headers === 'object' && Object.keys(ep.headers).length) return ep;
  const saved = savedRequestFor(p, ep);
  if (!saved) return ep;
  const query = ep.query && typeof ep.query === 'object' && Object.keys(ep.query).length ? ep.query : (saved.query || {});
  return {
    ...ep,
    headers: saved.headers || {},
    query,
    body: ep.body || saved.body || null,
    auth: saved.auth || ep.auth || 'default',
    extra: saved.extra || ep.extra || null,
  };
}

function ensureTests(p, endpoints, { storyKey, origin, sourceTag }, state) {
  let seq = get('SELECT MAX(seq) AS m FROM test_cases WHERE projectId = $p', { p: p.id }).m || 0;
  return endpoints.map((ep) => {
    const k = keyOf(ep.method, ep.path);
    let t = state.index.get(k);
    if (!t) {
      const d = simple.draftFor(withSavedRequest(p, ep), { origin, sourceTag });
      const pr = prioritise({ ...d }, { project: p });
      let id = nextId('TC', 5);
      while (repo.get('test_cases', id)) id = nextId('TC', 5);
      seq += 10;
      repo.insert('test_cases', {
        id, projectId: p.id, scenarioId: null, storyKey: storyKey || null, seq, ...d,
        sfValidation: null, cleanup: null, timeoutMs: null, object: null,
        priority: pr.priority, priorityReason: pr, status: 'ready', label: 'ASSUMED', automated: 1, createdAt: now(), updatedAt: now(),
      });
      t = repo.get('test_cases', id);
      state.index.set(k, t);
      state.created.add(id);
    }
    return t;
  });
}

/** Postman collection → the existing collection import, then the tests for its requests. */
async function fromPostman(p, file, storyKey, state) {
  let normalized;
  let drafts;
  try {
    normalized = normalizeCollection(file.content);
    drafts = postman.importCollection(normalized);
  } catch (e) {
    throw new HttpError(400, e.message, { action: 'Export the collection from Postman as Collection v2.1 JSON and share it again.' });
  }
  const hints = detectHints(normalized, drafts);
  let attached;
  try {
    attached = await postmanFor(p).attachExisting({ collection: normalized, importTests: true, storyKey, variables: hints.variables, hints });
  } catch (e) {
    throw new HttpError(400, e.explanation ? e.explanation.title : e.message, e.explanation || {});
  }
  (attached.testIds || []).forEach((id) => state.created.add(id));
  const byKey = new Map();
  for (const t of runnable(p)) {
    const k = `${keyOf(t.method, t.endpoint)} ${String(t.title).toLowerCase()}`;
    if (!byKey.has(k)) byKey.set(k, t);
  }
  return drafts.map((d) => byKey.get(`${keyOf(d.method, d.endpoint)} ${String(d.title).toLowerCase()}`)).filter(Boolean);
}

/** Project endpoint catalog entries that have no saved test yet, shaped like test rows for matching. */
function catalogCandidates(p, state) {
  return listEndpoints(p)
    .filter((e) => !state.index.has(keyOf(e.method, e.path)))
    .map((e) => ({ id: e.id, title: e.name, method: e.method, endpoint: e.path, keywords: e.keywords, catalog: e }));
}

function fromCatalog(p, candidate, state) {
  const e = candidate.catalog;
  const ep = {
    method: e.method, path: e.path, query: {},
    name: e.name && e.name !== `${e.method} ${e.path}` ? e.name : '',
    expectedStatus: null, successStatus: e.successStatus && e.successStatus.length ? e.successStatus : null,
    body: e.samplePayload || null, source: 'catalog',
  };
  return ensureTests(p, [ep], { origin: 'the project endpoint list', sourceTag: 'catalog' }, state)[0];
}

async function testThis(ctx) {
  const b = ctx.body || {};
  if (!b.projectId) throw new HttpError(400, 'Select a project first (top bar).', { action: 'Pick a project in the top bar, or create one.', href: '/projects/new', actionLabel: 'New project' });
  let p = getProject(b.projectId);
  const text = String(b.text || '').trim().slice(0, 200000);
  const file = b.file && typeof b.file === 'object' && String(b.file.content || '').trim()
    ? { name: String(b.file.name || 'Shared file').trim().slice(0, 120) || 'Shared file', content: String(b.file.content) }
    : null;
  const ids = Array.isArray(b.testCaseIds) ? b.testCaseIds.map(String).slice(0, 500) : [];
  if (!text && !file && !ids.length) throw new HttpError(400, 'Type what to test, add a Jira key, or share a file.');
  const conf = { confirmProductionWrites: Boolean(b.confirmProductionWrites), confirmDelete: Boolean(b.confirmDelete) };

  const state = { created: new Set(), index: new Map(), notes: [] };
  for (const t of runnable(p)) {
    if ((t.testType || 'Functional') !== 'Functional') continue;
    const k = keyOf(t.method, t.endpoint);
    if (!state.index.has(k)) state.index.set(k, t);
  }
  const reply = (kind, message, extra = {}) => {
    audit('agent', 'command.test-this', { user: ctx.user, projectId: p.id, detail: { kind, text: text.slice(0, 200), file: file ? file.name : undefined, runId: extra.runId } });
    return { mode: 'Execute', action: 'test-this', kind, projectId: p.id, message, notes: state.notes, ...extra };
  };

  let picked = [];
  let missing = null;
  let suggestions = [];
  let source = { type: 'sentence' };
  let story = null;
  let sourced = false; // a ticket, file or explicit test list named the endpoints

  if (ids.length) {
    picked = runnable(p).filter((t) => ids.includes(t.id));
    source = { type: 'stored' };
    sourced = true;
    if (!picked.length) missing = 'Those tests are no longer on this project.';
  } else {
    const storyKey = storyKeyIn(text);
    if (storyKey) {
      try { story = await refreshStory(p, storyKey); } catch (e) {
        if (!file) throw e;
        state.notes.push(`${storyKey} could not be loaded from Jira, so these tests are not linked to it.`);
      }
    }
    const linkKey = story ? story.key : null;

    if (file) {
      const kind = simple.detectFileKind(file.content);
      if (kind === 'binary') {
        throw new HttpError(400, `${file.name} is a binary file and cannot be read.`, { action: 'Share a text file: .txt, .md, .csv, .json (Postman collection or OpenAPI) or .yaml.' });
      }
      if (kind === 'environment') {
        let applied;
        try { applied = applyEnvironmentToProject(p, file.content, { user: ctx.user, ctx }); } catch (e) {
          throw new HttpError(400, e.message, { action: 'Export the environment from Postman as JSON ({ name, values }).' });
        }
        p = getProject(p.id);
        const envName = (applied.environment && applied.environment.name) || file.name;
        const link = { href: `/projects/${p.id}?tab=connection`, actionLabel: 'Check environment' };
        if (!text) return reply('info', `Environment “${envName}” is stored and active for ${p.name}. Its values fill {{variables}} when tests run.`, link);
        state.notes.push(`Environment “${envName}” is stored and active.`);
      } else if (kind === 'postman') {
        picked = await fromPostman(p, file, linkKey, state);
        p = getProject(p.id);
        source = { type: 'file', name: file.name, kind };
        sourced = true;
        if (!picked.length) missing = `${file.name} has no requests to run.`;
      } else {
        let eps;
        if (kind === 'openapi') {
          try { eps = simple.extractOpenApi(file.content); } catch (e) {
            throw new HttpError(400, `${file.name} could not be read as OpenAPI: ${e.message}`, { action: 'Share a valid OpenAPI 3 or Swagger 2 document (JSON or YAML).' });
          }
        } else eps = simple.extractWritten(file.content);
        saveDoc(p, file.name, file.content, ctx.user);
        source = { type: 'file', name: file.name, kind };
        sourced = true;
        if (eps.length) picked = ensureTests(p, eps, { storyKey: linkKey, origin: file.name, sourceTag: 'file' }, state);
        else {
          missing = kind === 'openapi'
            ? `${file.name} declares no operations under “paths”.`
            : `${file.name} has no endpoint written as METHOD /path, for example “GET /services/data/v62.0/limits”.`;
        }
      }
    }

    if (story && !sourced) {
      const eps = simple.extractWritten([story.summary, story.description, story.acceptanceCriteria].filter(Boolean).join('\n'));
      picked = eps.length
        ? ensureTests(p, eps, { storyKey: story.key, origin: `Jira ticket ${story.key}`, sourceTag: 'jira' }, state)
        : runnable(p).filter((t) => t.storyKey === story.key);
      source = { type: 'jira', storyKey: story.key, summary: story.summary };
      sourced = true;
      if (!picked.length) {
        missing = `${story.key} has no endpoint written as METHOD /path in its description or acceptance criteria, and no tests are saved for it yet.`;
      }
    }

    if (!sourced && text) {
      const eps = simple.extractWritten(text, { bareUrls: true });
      if (eps.length) {
        if (text.split('\n').length >= 3) saveDoc(p, 'Pasted text', text, ctx.user);
        picked = ensureTests(p, eps, { origin: 'the request typed on the home screen', sourceTag: 'sentence' }, state);
        source = { type: 'written' };
      } else {
        const stored = runnable(p);
        const wanted = [...text.matchAll(simple.TEST_ID_RX)].map((m) => m[0]);
        const byId = wanted.length ? stored.filter((t) => wanted.includes(t.id)) : [];
        const m = byId.length ? { matches: byId, tokens: [], missing: [], suggestions: [] } : simple.matchSentence(text, [...stored, ...catalogCandidates(p, state)]);
        source = { type: 'stored' };
        if (m.matches.length) {
          picked = m.matches.map((c) => (c.catalog ? fromCatalog(p, c, state) : c));
        } else if (!stored.length && !listEndpoints(p).length) {
          missing = `${p.name} has no stored endpoints yet. ${HOW}`;
        } else if (!m.tokens.length) {
          missing = 'Name the API to test, for example “test the guest access token”, or say “test everything”.';
        } else {
          missing = `No stored endpoint matches “${m.missing.join(' ')}”. ${HOW}`;
          suggestions = m.suggestions.filter((c) => !c.catalog).map((t) => brief(t));
        }
      }
    } else if (sourced && picked.length > 1 && text) {
      // Extra words next to a ticket or file narrow the run to the endpoints they name.
      const m = simple.matchSentence(story ? text.replace(story.key, ' ') : text, picked);
      if (m.tokens.length && m.matches.length && m.matches.length < picked.length) {
        state.notes.push(`Ran the ${m.matches.length} of ${picked.length} endpoint(s) that match “${m.tokens.join(' ')}”.`);
        picked = m.matches;
      }
    }
  }

  if (missing || !picked.length) return reply('missing', missing || 'Nothing to run.', { suggestions, source });

  const chosen = [...new Map(picked.map((t) => [t.id, t])).values()];
  const chosenIds = new Set(chosen.map((t) => t.id));
  const tests = withDependencies(p, chosen);
  const writes = tests.filter((t) => checkOperation(p, t, {}));
  for (const t of tests) {
    const safety = checkOperation(p, t, conf);
    if (safety) {
      throw new HttpError(409, safety.title, {
        ...safety, writeCount: writes.length, deleteCount: tests.filter((x) => String(x.method).toUpperCase() === 'DELETE').length,
      });
    }
  }
  if (writes.length) {
    audit('safety', 'production.writes-confirmed', { user: ctx.user, projectId: p.id, detail: { tests: tests.length, deletesConfirmed: conf.confirmDelete, via: 'test-this' } });
  }

  const label = `Test this: ${(text || (file && file.name) || `${tests.length} stored test(s)`).replace(/\s+/g, ' ').slice(0, 60)}`;
  const run = runner.startRun({
    project: p, testCases: tests, user: ctx.user,
    options: { ...conf, label, trigger: 'test-this', executor: 'platform', storyKeys: story ? [story.key] : undefined },
  });
  const made = tests.filter((t) => state.created.has(t.id)).length;
  const setup = tests.length - chosen.length;
  const from = source.type === 'jira' ? `Jira ticket ${source.storyKey}`
    : source.type === 'file' ? source.name
      : source.type === 'written' ? 'the call you wrote'
        : 'the stored endpoints';
  const message = `Running ${chosen.length} test${chosen.length === 1 ? '' : 's'} from ${from}`
    + `${made ? ` (${made} new)` : ''}${setup ? `, after ${setup} setup call${setup === 1 ? '' : 's'}` : ''} in ${p.environment}.`;
  return reply('run', message, {
    runId: run.id, total: run.total, created: made, source,
    tests: tests.map((t) => brief(t, { isNew: state.created.has(t.id), setup: !chosenIds.has(t.id) })),
  });
}

module.exports = { testThis };
