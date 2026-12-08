'use strict';
/** Jira stories, story → test generation proposals, approval, traceability and regression impact. */
const crypto = require('node:crypto');
const { route, HttpError, required } = require('../http');
const { repo, all, get, now, audit, nextId, transaction } = require('../db');
const { salesforceFor, jiraFor, postmanFor } = require('../connectors');
const { generateProposedSuite, openapiSummaries, normalizeInputSource, INPUT_SOURCES } = require('../engine/cli-generator');
const { generationBasis } = require('../engine/generator');
const { classifyStory } = require('../engine/classifier');
const { checkOperation, isProduction, PRODUCTION_WARNING } = require('../engine/safety');
const runner = require('../engine/runner');
const { projectFrom, getProject, paginate, likeFilter, inFilter } = require('./util');
const { applyStoryKey, hasTag } = require('./tests');

function upsertStory(projectId, s, source) {
  const existing = repo.one('stories', 'projectId = $p AND key = $k', { p: projectId, k: s.key });
  const row = {
    projectId, key: s.key, summary: s.summary || '(no summary)', description: s.description || '', acceptanceCriteria: s.acceptanceCriteria || '',
    issueType: s.issueType || 'Story', status: s.status || null, priority: s.priority || null, sprint: s.sprint || null,
    components: s.components || [], labels: s.labels || [],
    endpointIds: s.endpointIds || (existing && existing.endpointIds) || [],
    assignee: s.assignee || null, url: s.url || null, source, syncedAt: now(),
  };
  if (existing) { repo.update('stories', existing.id, row); return { ...existing, ...row }; }
  const r = { id: crypto.randomUUID(), ...row };
  repo.insert('stories', r);
  return r;
}

/** A script belongs on the ticket after the user approves it. Imported or merely attached scripts stay on Tests. */
function suiteNameFrom(body, storyKey) {
  const name = String((body && body.suiteName) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || `${storyKey} suite`;
}

function saveStorySuite(projectId, storyKey, suite) {
  const story = repo.one('stories', 'projectId = $p AND key = $k', { p: projectId, k: storyKey });
  if (!story) return null;
  const suites = Array.isArray(story.suites) ? story.suites.slice() : [];
  suites.push(suite);
  repo.update('stories', story.id, { suites });
  return suite;
}

function isApprovedScript(t, { demo = false, storyApproved = false } = {}) {
  const tags = Array.isArray(t.tags) ? t.tags : [];
  if (tags.includes('imported')) return false;
  if (tags.includes('approved') || tags.includes('generated')) return true;
  return Boolean(demo && storyApproved && t.scenarioId);
}

function approvedSql(demo) {
  return demo
    ? `AND IFNULL(tags, '') NOT LIKE '%"imported"%' AND (tags LIKE '%"generated"%' OR tags LIKE '%"approved"%' OR scenarioId IS NOT NULL)`
    : `AND (tags LIKE '%"generated"%' OR tags LIKE '%"approved"%')`;
}

function storyCoverage(projectId, demo = false) {
  const rows = all(`SELECT storyKey, COUNT(*) AS tests, SUM(CASE WHEN lastResult = 'passed' THEN 1 ELSE 0 END) AS passed,
    SUM(CASE WHEN lastResult = 'failed' THEN 1 ELSE 0 END) AS failed, SUM(CASE WHEN lastResult = 'blocked' THEN 1 ELSE 0 END) AS blocked,
    SUM(CASE WHEN lastResult IS NOT NULL THEN 1 ELSE 0 END) AS executed FROM test_cases WHERE projectId = $p ${approvedSql(demo)} GROUP BY storyKey`, { p: projectId });
  return Object.fromEntries(rows.map((r) => [r.storyKey, r]));
}

route('GET', '/api/stories', (ctx) => {
  const p = projectFrom(ctx);
  const where = ['projectId = $p']; const params = { p: p.id };
  likeFilter(where, params, ['key', 'summary', 'description'], ctx.query.q);
  inFilter(where, params, 'sprint', ctx.query.sprint, 'sp');
  inFilter(where, params, 'status', ctx.query.status, 'st');
  const page = paginate('stories', ctx, { where, params, sortable: ['key', 'summary', 'status', 'priority', 'sprint', 'syncedAt'], defaultSort: 'key', defaultDir: 'ASC' });
  const cov = storyCoverage(p.id, p.mode === 'demo');
  const defects = Object.fromEntries(all('SELECT storyKey, COUNT(*) AS n FROM defects WHERE projectId = $p GROUP BY storyKey', { p: p.id }).map((r) => [r.storyKey, r.n]));
  page.items = page.items.map((s) => ({ ...s, coverage: cov[s.key] || { tests: 0, passed: 0, failed: 0, blocked: 0, executed: 0 }, defects: defects[s.key] || 0, classification: classifyStory(s) }));
  page.sprints = all('SELECT DISTINCT sprint FROM stories WHERE projectId = $p AND sprint IS NOT NULL ORDER BY sprint', { p: p.id }).map((r) => r.sprint);
  return page;
});

route('POST', '/api/stories/sync', async (ctx) => {
  const p = projectFrom(ctx);
  const jira = jiraFor(p);
  if (!jira.available) throw new HttpError(503, jira.unavailableExplanation().title, jira.unavailableExplanation());
  try {
    const issues = await jira.searchStories({ jql: ctx.body.jql });
    const saved = transaction(() => issues.map((i) => upsertStory(p.id, i, p.mode === 'demo' ? 'demo-jira' : 'jira')));
    audit('jira', 'stories.synced', { user: ctx.user, projectId: p.id, detail: { count: saved.length, jql: ctx.body.jql || null } });
    require('../engine/workflow').touch(p.id, 'jira', saved.length ? 'completed' : 'in_progress', { stories: saved.length });
    return { synced: saved.length };
  } catch (e) { throw new HttpError(502, e.explanation ? e.explanation.title : e.message, e.explanation || {}); }
});

route('POST', '/api/stories', (ctx) => {
  const p = projectFrom(ctx);
  required(ctx.body, ['key', 'summary']);
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(ctx.body.key)) throw new HttpError(400, 'Story key must look like PROJ-123.');
  const s = upsertStory(p.id, ctx.body, 'manual');
  audit('jira', 'story.added-manually', { user: ctx.user, projectId: p.id, detail: { key: s.key } });
  return s;
});

route('PATCH', '/api/stories/:key', (ctx) => {
  const p = projectFrom(ctx);
  const s = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: ctx.params.key });
  if (!s) throw new HttpError(404, `Story ${ctx.params.key} is not on this project.`);
  const patch = {};
  if (Array.isArray(ctx.body && ctx.body.endpointIds)) {
    patch.endpointIds = ctx.body.endpointIds.map(String).filter((id) => /^EP-/i.test(id)).slice(0, 40);
  }
  if (!Object.keys(patch).length) throw new HttpError(400, 'Nothing to update. Send endpointIds.');
  repo.update('stories', s.id, patch);
  audit('jira', 'story.updated', { user: ctx.user, projectId: p.id, detail: { key: s.key, ...patch } });
  return { ...s, ...patch };
});

route('GET', '/api/stories/:key', async (ctx) => {
  const p = projectFrom(ctx);
  let s = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: ctx.params.key });
  if (!s || ctx.query.refresh === 'true') {
    const jira = jiraFor(p);
    if (!jira.available && !s) throw new HttpError(404, `Story ${ctx.params.key} is not cached and Jira is unavailable.`, jira.unavailableExplanation());
    if (jira.available) {
      try { s = upsertStory(p.id, await jira.getIssue(ctx.params.key), p.mode === 'demo' ? 'demo-jira' : 'jira'); } catch (e) {
        if (!s) throw new HttpError(404, e.explanation ? e.explanation.title : e.message, e.explanation || {});
      }
    }
  }
  const scenarios = repo.find('scenarios', 'projectId = $p AND storyKey = $k', { p: p.id, k: s.key }, 'ORDER BY createdAt');
  const storedSuites = Array.isArray(s.suites) ? s.suites : [];
  const suiteIdSet = new Set(storedSuites.flatMap((suite) => [].concat(suite.testCaseIds || [], suite.order || [])));
  const storyApproved = Boolean(get("SELECT 1 AS ok FROM proposals WHERE projectId = $p AND storyKey = $k AND status = 'approved' LIMIT 1", { p: p.id, k: s.key }));
  const tests = all('SELECT id, scenarioId, title, method, endpoint, testType, priority, status, label, lastResult, lastRunAt, tags, seq FROM test_cases WHERE projectId = $p AND storyKey = $k ORDER BY seq, id', { p: p.id, k: s.key })
    .map((t) => {
      let tags = t.tags;
      if (typeof tags === 'string') {
        try { tags = JSON.parse(tags || '[]'); } catch { tags = []; }
      }
      return { ...t, tags: tags || [] };
    })
    .filter((t) => suiteIdSet.has(t.id) || isApprovedScript(t, { demo: p.mode === 'demo', storyApproved }));
  const known = new Set(tests.map((t) => t.id));
  let suites = storedSuites.map((suite) => ({
    id: suite.id,
    name: suite.name,
    proposalId: suite.proposalId || null,
    testCaseIds: (suite.testCaseIds || []).filter((id) => known.has(id)),
    order: (suite.order || suite.testCaseIds || []).filter((id) => known.has(id)),
  })).filter((suite) => suite.testCaseIds.length);
  if (!suites.length && tests.length) {
    const ids = tests.map((t) => t.id);
    suites = [{ id: null, name: 'Approved scripts', proposalId: null, testCaseIds: ids, order: ids }];
  }
  const scenarioIds = new Set(tests.map((t) => t.scenarioId).filter(Boolean));
  const defects = repo.find('defects', 'projectId = $p AND storyKey = $k', { p: p.id, k: s.key });
  const proposals = all('SELECT id, status, createdAt, decidedAt FROM proposals WHERE projectId = $p AND storyKey = $k ORDER BY createdAt DESC LIMIT 5', { p: p.id, k: s.key });
  return { ...s, suites, scenarios: scenarios.filter((sc) => scenarioIds.has(sc.id)), tests, defects, proposals, coverage: storyCoverage(p.id, p.mode === 'demo')[s.key] || null, classification: classifyStory(s) };
});

function loadStoryDocs(p, docIds, { includeAllIfEmpty = false } = {}) {
  let docs = repo.find('context_docs', 'projectId = $p', { p: p.id }, 'ORDER BY updatedAt DESC');
  if (Array.isArray(docIds) && docIds.length) {
    const want = new Set(docIds.map(String));
    docs = docs.filter((d) => want.has(String(d.id)));
  } else if (!includeAllIfEmpty) {
    return [];
  }
  return docs;
}

function ensureDocStory(p, docs) {
  const names = (docs || []).map((d) => d.name).filter(Boolean).join(', ');
  return upsertStory(p.id, {
    key: 'DOC',
    summary: names ? `Integration docs: ${names.slice(0, 180)}` : 'Integration documentation',
    description: (docs || []).map((d) => `## ${d.name}\n${d.body || ''}`).join('\n\n').slice(0, 20000),
    acceptanceCriteria: '',
    issueType: 'Document',
    status: 'To Do',
  }, 'docs');
}

function resolveInputSource(raw, { hasDocs }) {
  const src = normalizeInputSource(raw);
  if (src) return src;
  return hasDocs ? 'jira+docs' : 'jira';
}

const STORY_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;

function requestedStoryKeys(body = {}) {
  const out = [];
  const add = (value) => {
    if (value == null || value === false || value === true) return;
    if (Array.isArray(value)) { value.forEach(add); return; }
    String(value).split(/[\s,]+/).forEach((part) => {
      const key = part.trim().toUpperCase();
      if (STORY_KEY_RE.test(key)) out.push(key);
    });
  };
  add(body.storyKey);
  add(body.issueKey);
  add(body.keys);
  add(body.storyKeys);
  return [...new Set(out)];
}

function deleteStoryGenerated(p, storyKey) {
  const tests = repo.find('test_cases', 'projectId = $p AND storyKey = $k', { p: p.id, k: storyKey });
  const scenarios = repo.find('scenarios', 'projectId = $p AND storyKey = $k', { p: p.id, k: storyKey });
  const ids = [];
  let unlinked = 0;
  tests.forEach((t) => {
    if (hasTag(t, 'imported')) {
      repo.update('test_cases', t.id, { storyKey: null, updatedAt: now() });
      unlinked++;
    } else {
      repo.remove('test_cases', t.id);
      ids.push(t.id);
    }
  });
  let scenariosRemoved = 0;
  scenarios.forEach((s) => {
    const n = get('SELECT COUNT(*) AS n FROM test_cases WHERE scenarioId = $s', { s: s.id }).n;
    if (!n) { repo.remove('scenarios', s.id); scenariosRemoved++; }
  });
  return { tests: ids.length, unlinked, scenarios: scenariosRemoved, ids };
}

async function resolveStory(p, storyKey, { fetchIfMissing = true } = {}) {
  let story = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: storyKey });
  if (!story && fetchIfMissing) {
    const jira = jiraFor(p);
    if (!jira.available) throw new HttpError(404, `Story ${storyKey} not found locally and Jira is unavailable.`, jira.unavailableExplanation());
    story = upsertStory(p.id, await jira.getIssue(storyKey), 'jira');
  }
  if (!story) throw new HttpError(404, `Story ${storyKey} is not on this project.`);
  return story;
}

/** Latest text of a story: re-read from Jira when it is reachable, otherwise the cached copy. */
async function refreshStory(p, storyKey) {
  const cached = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: storyKey });
  const jira = jiraFor(p);
  if (!jira.available) {
    if (cached) return cached;
    throw new HttpError(404, `${storyKey} is not saved on this project and Jira is not connected.`, { ...jira.unavailableExplanation(), href: `/projects/${p.id}?tab=connection`, actionLabel: 'Connect Jira' });
  }
  try {
    return upsertStory(p.id, await jira.getIssue(storyKey), p.mode === 'demo' ? 'demo-jira' : 'jira');
  } catch (e) {
    if (cached) return cached;
    throw new HttpError(404, e.explanation ? e.explanation.title : e.message, e.explanation || {});
  }
}

// ── Generation ──
async function proposeSuite(p, story, user, opts = {}) {
  const sf = salesforceFor(p);
  const t0 = Date.now();
  const listed = Array.isArray(opts.docIds);
  const requested = listed ? opts.docIds.map(String) : [];
  const inputSource = resolveInputSource(opts.inputSource, { hasDocs: requested.length > 0 });
  const wantDocs = inputSource !== 'jira';
  let docs = [];
  if (wantDocs) {
    if (listed && requested.length) docs = loadStoryDocs(p, requested, { includeAllIfEmpty: false });
    else if (listed && !requested.length) docs = [];
    else docs = loadStoryDocs(p, [], { includeAllIfEmpty: true });
  }
  if (inputSource === 'docs' && !docs.length) {
    throw new HttpError(400, 'Select at least one integration document to generate from docs.', { action: 'Paste or upload a local integration doc on Connections or the story page, then generate again.' });
  }
  const basis = generationBasis(story, docs, inputSource);
  if (!basis.ok) {
    const onlyJira = basis.src === 'jira';
    throw new HttpError(400, onlyJira
      ? `${story.key} has no acceptance criteria, so no API tests were created.`
      : `${story.key} has no acceptance criteria and no integration document, so no API tests were created.`, {
      action: onlyJira
        ? 'Add acceptance criteria on the ticket, or generate with an integration document as well.'
        : 'Add acceptance criteria on the ticket, or add an integration document, then generate again.',
    });
  }
  const openapi = inputSource === 'jira' ? [] : openapiSummaries(p);
  const { analysis, scenarios, source } = await generateProposedSuite({ project: p, story, sf, docs, openapi, inputSource });
  const classification = inputSource === 'docs'
    ? { needsApiTesting: true, confidence: 'medium', reasons: ['Generated from an integration document (ASSUMED).'] }
    : classifyStory(story);
  const createdBy = `${user} · ${source || 'engine'}`;
  const proposal = {
    id: nextId('GEN', 4), projectId: p.id, storyKey: story.key, status: 'proposed',
    analysis: {
      ...analysis,
      classification,
      generationMs: Date.now() - t0,
      generator: source || 'engine',
      inputSource,
      docsUsed: docs.map((d) => ({ id: d.id, name: d.name })),
    },
    scenarios, createdBy, createdAt: now(),
  };
  repo.insert('proposals', proposal);
  audit('generation', 'suite.proposed', { user, projectId: p.id, detail: { proposalId: proposal.id, storyKey: story.key, source: source || 'engine', inputSource, scenarios: scenarios.length, tests: scenarios.reduce((n, s) => n + s.testCases.length, 0), docs: docs.length } });
  require('../engine/workflow').touch(p.id, 'generate', 'completed', { proposalId: proposal.id, storyKey: story.key, inputSource });
  require('../engine/workflow').touch(p.id, 'review', 'requires_approval', { proposalId: proposal.id });
  return proposal;
}

route('POST', '/api/generate', async (ctx) => {
  const p = projectFrom(ctx);
  const keys = requestedStoryKeys(ctx.body);
  const inputSource = resolveInputSource(ctx.body.inputSource || ctx.body.source, { hasDocs: Array.isArray(ctx.body.docIds) && ctx.body.docIds.length });
  let story;
  if (keys[0]) story = await resolveStory(p, keys[0]);
  else if (inputSource === 'docs') {
    const docs = loadStoryDocs(p, ctx.body.docIds, { includeAllIfEmpty: true });
    if (!docs.length) throw new HttpError(400, 'Add an integration document before generating from docs.');
    story = ensureDocStory(p, docs);
  } else {
    required(ctx.body, ['storyKey']);
  }
  return proposeSuite(p, story, ctx.user, { docIds: ctx.body.docIds, inputSource });
});

route('POST', '/api/stories/plan-from-docs', async (ctx) => {
  const p = projectFrom(ctx);
  const docIds = Array.isArray(ctx.body.docIds) ? ctx.body.docIds.map(String) : [];
  const keys = requestedStoryKeys(ctx.body);
  let story;
  if (keys[0]) story = await resolveStory(p, keys[0]);
  else {
    const docs = loadStoryDocs(p, docIds, { includeAllIfEmpty: !docIds.length });
    if (!docs.length) throw new HttpError(400, 'Add an integration document before generating from docs.');
    story = ensureDocStory(p, docs);
  }
  // No docIds means "all project docs", same as the story-less path above.
  const proposal = await proposeSuite(p, story, ctx.user, { docIds: docIds.length ? docIds : undefined, inputSource: 'docs' });
  return { ...proposal, approved: false, note: 'Proposal only. Approve in the UI before tests are saved or run.' };
});

route('POST', '/api/stories/:key/link-tests', async (ctx) => {
  const p = projectFrom(ctx);
  const story = await resolveStory(p, String(ctx.params.key || '').toUpperCase(), { fetchIfMissing: true });
  const ids = (ctx.body && (ctx.body.ids || ctx.body.testCaseIds)) || [];
  if (!ids.length) throw new HttpError(400, 'Select at least one test case to attach.');
  const r = applyStoryKey(p, ids, story.key, ctx.user);
  return { ...r, storyKey: story.key, linked: r.updated };
});

function suiteOrder(story, body) {
  const allowed = new Set();
  for (const suite of (Array.isArray(story.suites) ? story.suites : [])) {
    for (const id of [].concat(suite.testCaseIds || [], suite.order || [])) allowed.add(id);
  }
  const onStory = all('SELECT id FROM test_cases WHERE projectId = $p AND storyKey = $k', { p: story.projectId, k: story.key });
  onStory.forEach((row) => allowed.add(row.id));
  const order = [];
  const seen = new Set();
  for (const raw of (body && (body.order || body.testCaseIds)) || []) {
    const id = String(raw);
    if (seen.has(id) || !allowed.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  if (!order.length) throw new HttpError(400, 'Keep at least one approved script in the sequence.');
  return order;
}

route('POST', '/api/stories/:key/suites', (ctx) => {
  const p = projectFrom(ctx);
  const story = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: String(ctx.params.key || '').toUpperCase() });
  if (!story) throw new HttpError(404, `Story ${ctx.params.key} is not on this project.`);
  const order = suiteOrder(story, ctx.body);
  const suite = saveStorySuite(p.id, story.key, {
    id: nextId('SUITE', 4),
    name: suiteNameFrom(ctx.body, story.key),
    testCaseIds: order.slice(),
    order,
    createdAt: now(),
  });
  audit('tests', 'story.suite-saved', { user: ctx.user, projectId: p.id, detail: { storyKey: story.key, suiteId: suite && suite.id, count: order.length } });
  return suite;
});

route('PATCH', '/api/stories/:key/suites/:suiteId', (ctx) => {
  const p = projectFrom(ctx);
  const story = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: String(ctx.params.key || '').toUpperCase() });
  if (!story) throw new HttpError(404, `Story ${ctx.params.key} is not on this project.`);
  const suites = Array.isArray(story.suites) ? story.suites.slice() : [];
  const suite = suites.find((item) => item.id === ctx.params.suiteId);
  if (!suite) throw new HttpError(404, `Suite ${ctx.params.suiteId} is not on ${story.key}.`);
  const order = suiteOrder(story, ctx.body);
  suite.order = order;
  suite.testCaseIds = [...new Set([...(suite.testCaseIds || []), ...order])];
  if (ctx.body && ctx.body.name) {
    const name = String(ctx.body.name).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (name) suite.name = name;
  }
  repo.update('stories', story.id, { suites });
  audit('tests', 'story.suite-sequenced', { user: ctx.user, projectId: p.id, detail: { storyKey: story.key, suiteId: suite.id, count: order.length } });
  return suite;
});

route('DELETE', '/api/stories/:key/tests', (ctx) => {
  const p = projectFrom(ctx);
  const story = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: ctx.params.key });
  if (!story) throw new HttpError(404, `Story ${ctx.params.key} is not on this project.`);
  const r = transaction(() => deleteStoryGenerated(p, story.key));
  audit('tests', 'story.tests-deleted', { user: ctx.user, projectId: p.id, detail: { storyKey: story.key, ...r } });
  return { deleted: true, storyKey: story.key, tests: r.tests, unlinked: r.unlinked || 0, scenarios: r.scenarios };
});

route('PATCH', '/api/proposals/:id', (ctx) => {
  const pr = repo.get('proposals', ctx.params.id);
  if (!pr) throw new HttpError(404, `Proposal ${ctx.params.id} not found.`);
  if (pr.status !== 'proposed') throw new HttpError(409, `Proposal ${pr.id} was already ${pr.status}.`, { action: 'Generate a new proposal if you need to change tests.' });
  const remove = Array.isArray(ctx.body.removeTests) ? ctx.body.removeTests : [];
  if (!remove.length && ctx.body.clearAll !== true) throw new HttpError(400, 'Send removeTests or clearAll=true.');
  let scenarios = pr.scenarios || [];
  if (ctx.body.clearAll) scenarios = [];
  else {
    const drop = new Set(remove.map((x) => `${Number(x.si)}:${Number(x.ti)}`));
    scenarios = scenarios.map((s, si) => ({
      ...s,
      testCases: (s.testCases || []).filter((_, ti) => !drop.has(`${si}:${ti}`)),
    })).filter((s) => (s.testCases || []).length);
  }
  repo.update('proposals', pr.id, { scenarios });
  audit('generation', 'proposal.tests-removed', { user: ctx.user, projectId: pr.projectId, detail: { proposalId: pr.id, remaining: scenarios.reduce((n, s) => n + s.testCases.length, 0) } });
  return { ...pr, scenarios };
});

route('POST', '/api/stories/sync-and-generate', async (ctx) => {
  const p = projectFrom(ctx);
  const jira = jiraFor(p);
  if (!jira.available) throw new HttpError(503, jira.unavailableExplanation().title, jira.unavailableExplanation());
  const onlyNeedingApi = ctx.body.onlyNeedingApi !== false;
  const keys = requestedStoryKeys(ctx.body);
  let issues;
  try {
    if (keys.length) {
      issues = [];
      for (const key of keys) issues.push(await jira.getIssue(key));
    } else {
      issues = await jira.searchStories({ jql: ctx.body.jql });
    }
  } catch (e) {
    const code = e.code || (e.explanation && e.explanation.code);
    const missing = code === 'JIRA_404' || code === 'INVALID_KEY';
    throw new HttpError(missing ? 404 : 502, e.explanation ? e.explanation.title : e.message, e.explanation || {});
  }
  const saved = transaction(() => issues.map((i) => upsertStory(p.id, i, p.mode === 'demo' ? 'demo-jira' : 'jira')));
  audit('jira', 'stories.synced', { user: ctx.user, projectId: p.id, detail: { count: saved.length, jql: ctx.body.jql || null, generate: true, storyKeys: keys.length ? keys : null } });
  const selected = saved.filter((s) => {
    const cls = classifyStory(s);
    return onlyNeedingApi ? cls.needsApiTesting : true;
  });
  const skipped = saved.length - selected.length;
  const proposals = [];
  const errors = [];
  const inputSource = resolveInputSource(ctx.body.inputSource || ctx.body.source, { hasDocs: false });
  const docIds = Array.isArray(ctx.body.docIds) ? ctx.body.docIds.map(String) : [];
  for (const story of selected) {
    try {
      const pr = await proposeSuite(p, story, ctx.user, { inputSource: inputSource === 'docs' ? 'jira' : inputSource, docIds });
      const tests = pr.scenarios.reduce((n, s) => n + s.testCases.length, 0);
      proposals.push({
        id: pr.id, storyKey: story.key, summary: story.summary, scenarios: pr.scenarios.length, tests,
        classification: pr.analysis.classification, generator: (pr.analysis && pr.analysis.generator) || 'engine',
        approved: false,
      });
    } catch (e) {
      errors.push({ storyKey: story.key, title: e.explanation ? e.explanation.title : e.message });
    }
  }
  const approveIgnored = Boolean(ctx.body.approve);
  return {
    synced: saved.length, selected: selected.length, skipped, proposals, errors,
    approved: false,
    approveIgnored,
    scoped: keys.length > 0,
    storyKeys: keys,
    approveNote: approveIgnored
      ? 'approve is ignored: this endpoint is generate-only. Story suites require a human to POST /api/proposals/:id/approve.'
      : null,
  };
});

route('GET', '/api/proposals/:id', (ctx) => {
  const pr = repo.get('proposals', ctx.params.id);
  if (!pr) throw new HttpError(404, `Proposal ${ctx.params.id} not found.`);
  return pr;
});

route('GET', '/api/proposals', (ctx) => {
  const p = projectFrom(ctx);
  return repo.find('proposals', 'projectId = $p', { p: p.id }, 'ORDER BY createdAt DESC LIMIT 50').map((row) => {
    const a = row.analysis || {};
    return {
      id: row.id, storyKey: row.storyKey, status: row.status, createdBy: row.createdBy,
      createdAt: row.createdAt, decidedAt: row.decidedAt,
      generator: a.generator || null,
      inputSource: a.inputSource || null,
      traceability: a.traceability || null,
    };
  });
});

/**
 * Approve a proposal (optionally a subset). Creates scenarios/test cases.
 * Jira is only updated when postToJira === true (explicit user choice).
 */
route('POST', '/api/proposals/:id/approve', async (ctx) => {
  const pr = repo.get('proposals', ctx.params.id);
  if (!pr) throw new HttpError(404, `Proposal ${ctx.params.id} not found.`);
  if (pr.status !== 'proposed') throw new HttpError(409, `Proposal ${pr.id} was already ${pr.status}.`, { action: 'Generate a new proposal for this story.' });
  const p = getProject(pr.projectId);
  const selected = ctx.body.selected; // { [scenarioIndex]: [testIndex,...] } or undefined = all
  const suiteName = suiteNameFrom(ctx.body, pr.storyKey);
  const startSeq = (get('SELECT MAX(seq) AS m FROM test_cases WHERE projectId = $p', { p: p.id }).m || 0) + 100;
  const created = { scenarios: 0, tests: 0, ids: [], suite: null };
  transaction(() => {
    pr.scenarios.forEach((s, si) => {
      const picks = selected ? (selected[si] || []) : s.testCases.map((_, i) => i);
      if (!picks.length) return;
      const scId = nextId('TS', 4);
      repo.insert('scenarios', { id: scId, projectId: p.id, storyKey: pr.storyKey, title: s.title, description: s.description, apiType: s.apiType, object: s.object, type: s.type, priority: s.priority, label: s.label, status: 'active', createdAt: now(), updatedAt: now() });
      created.scenarios++;
      picks.forEach((ti) => {
        const t = s.testCases[ti];
        if (!t) return;
        const id = nextId('TC', 5);
        repo.insert('test_cases', {
          id, projectId: p.id, scenarioId: scId, storyKey: pr.storyKey, seq: startSeq + si * 1000 + (t.seqHint || ti),
          title: t.title, description: t.description || null, apiType: t.apiType || 'REST', method: t.method, endpoint: t.endpoint, auth: t.auth || 'default',
          headers: t.headers || {}, query: t.query || {}, body: t.body === undefined ? null : t.body, bodyRaw: t.bodyRaw || null, assertions: t.assertions || [], extract: t.extract || [],
          sfValidation: t.sfValidation || null, cleanup: t.cleanup || null, timeoutMs: t.timeoutMs || null, object: t.object || s.object || null,
          testType: t.testType, priority: t.priority, priorityReason: t.priorityReason || null, status: t.status || 'ready', label: t.label || s.label,
          tags: [...new Set([...(t.tags || []), 'generated', 'approved', `source:${(pr.analysis && pr.analysis.inputSource) || 'jira+docs'}`])], automated: 1,
          createdAt: now(), updatedAt: now(),
        });
        created.tests++;
        created.ids.push(id);
      });
    });
    const suite = created.ids.length ? {
      id: nextId('SUITE', 4), name: suiteName, proposalId: pr.id,
      testCaseIds: created.ids.slice(), order: created.ids.slice(), createdAt: now(),
    } : null;
    if (suite) created.suite = saveStorySuite(p.id, pr.storyKey, suite);
    repo.update('proposals', pr.id, { status: 'approved', decidedAt: now(), decision: { by: ctx.user, selected: selected || 'all', suiteName, testCaseIds: created.ids.slice(), postToJira: Boolean(ctx.body.postToJira) } });
  });
  audit('generation', 'suite.approved', { user: ctx.user, projectId: p.id, detail: { proposalId: pr.id, storyKey: pr.storyKey, ...created, ids: undefined } });
  require('../engine/workflow').touch(p.id, 'approve', 'completed', { proposalId: pr.id, tests: created.tests });
  require('../engine/workflow').touch(p.id, 'review', 'completed', { proposalId: pr.id });
  let postman = null;
  try {
    const tests = repo.find('test_cases', 'projectId = $p', { p: p.id }, 'ORDER BY seq');
    postman = await postmanFor(p).syncApproved(tests);
    require('../engine/workflow').touch(p.id, 'postman', postman.mcp ? 'completed' : 'in_progress', { collectionId: postman.collectionId, mcp: postman.mcp, tests: tests.length });
  } catch (e) {
    postman = { ok: false, mcp: false, title: (e.explanation && e.explanation.title) || e.message, notice: 'Tests were approved. Postman sync did not complete.' };
  }
  let jira = null;
  if (ctx.body.postToJira) {
    const conn = jiraFor(p);
    if (!conn.available) jira = { ok: false, ...conn.unavailableExplanation() };
    else {
      try {
        const byType = {};
        pr.scenarios.forEach((s) => { byType[s.type] = (byType[s.type] || 0) + s.testCases.length; });
        await conn.addComment(pr.storyKey, `API test coverage generated and approved by ${ctx.user}.\n\n- Scenarios: ${created.scenarios}\n- Test cases: ${created.tests}\n${Object.entries(byType).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\nMetadata provenance: ${pr.analysis.metadataLabel}. Generated by Salesforce API QA Platform.`);
        await conn.addLabels(pr.storyKey, ['api-tests-generated']);
        jira = { ok: true, comment: true, label: 'api-tests-generated' };
        audit('jira', 'story.commented', { user: ctx.user, projectId: p.id, detail: { key: pr.storyKey } });
      } catch (e) { jira = { ok: false, ...(e.explanation || { title: e.message }) }; }
    }
  }
  let run = null;
  if (ctx.body.runNow) {
    const tests = created.ids.map((id) => repo.get('test_cases', id)).filter(Boolean);
    const runOpts = {
      confirmProductionWrites: Boolean(ctx.body.confirmProductionWrites),
      confirmDelete: Boolean(ctx.body.confirmDelete),
      skipWrites: Boolean(ctx.body.skipWrites),
      label: `Approved ${pr.id} · ${pr.storyKey}`,
      trigger: 'approve-runNow',
      postResultToJira: Boolean(ctx.body.postResultToJira),
      storyKeys: [pr.storyKey],
      proposalId: pr.id,
      traceability: (pr.analysis && pr.analysis.traceability) || null,
      executor: ['playwright', 'postman', 'platform'].includes(String(ctx.body.executor || '').toLowerCase())
        ? String(ctx.body.executor).toLowerCase() : 'auto',
    };
    const start = (list) => {
      const started = runner.startRun({ project: p, testCases: list, user: ctx.user, options: runOpts });
      return { started: true, id: started.id, total: started.total };
    };
    if (isProduction(p)) {
      const writes = tests.filter((t) => checkOperation(p, t, {}));
      const deletes = tests.filter((t) => String(t.method).toUpperCase() === 'DELETE');
      if (writes.length && !runOpts.confirmProductionWrites && !runOpts.skipWrites) {
        run = { started: false, code: 'PRODUCTION_CONFIRMATION_REQUIRED', requires: 'confirmProductionWrites', title: PRODUCTION_WARNING, writeCount: writes.length, deleteCount: deletes.length };
      } else if (deletes.length && runOpts.confirmProductionWrites && !runOpts.confirmDelete && !runOpts.skipWrites) {
        run = { started: false, code: 'PRODUCTION_DELETE_CONFIRMATION_REQUIRED', requires: 'confirmDelete', title: `${PRODUCTION_WARNING} ${deletes.length} DELETE operation(s) require a second confirmation.`, deleteCount: deletes.length };
      } else {
        const executable = runOpts.skipWrites ? tests.filter((t) => !checkOperation(p, t, {})) : tests;
        run = executable.length ? start(executable) : { started: false, title: 'All selected tests modify data; nothing left to run in read-only mode.' };
      }
    } else {
      run = tests.length ? start(tests) : { started: false, title: 'No test cases to run.' };
    }
  }
  return { ...created, jira, postman, run };
});

route('POST', '/api/proposals/:id/reject', (ctx) => {
  const pr = repo.get('proposals', ctx.params.id);
  if (!pr) throw new HttpError(404, `Proposal ${ctx.params.id} not found.`);
  repo.update('proposals', pr.id, { status: 'rejected', decidedAt: now(), decision: { by: ctx.user, reason: ctx.body.reason || null } });
  audit('generation', 'suite.rejected', { user: ctx.user, projectId: pr.projectId, detail: { proposalId: pr.id } });
  return { rejected: true };
});

// ── Traceability ──
route('GET', '/api/traceability', (ctx) => {
  const p = projectFrom(ctx);
  const stories = repo.find('stories', 'projectId = $p', { p: p.id }, 'ORDER BY key');
  const scenarios = all('SELECT id, storyKey, title, type, priority, label FROM scenarios WHERE projectId = $p', { p: p.id });
  const tests = all('SELECT id, scenarioId, storyKey, title, method, endpoint, testType, priority, lastResult, lastRunAt FROM test_cases WHERE projectId = $p ORDER BY seq', { p: p.id });
  const lastResults = Object.fromEntries(all(`SELECT r.testCaseId, r.id, r.runId, r.status, r.statusCode, r.responseMs, r.defectKey FROM run_results r
    JOIN (SELECT testCaseId, MAX(startedAt) AS m FROM run_results WHERE projectId = $p GROUP BY testCaseId) x ON x.testCaseId = r.testCaseId AND x.m = r.startedAt WHERE r.projectId = $p`, { p: p.id }).map((r) => [r.testCaseId, r]));
  const defects = all('SELECT id, key, summary, status, severity, testCaseId, storyKey FROM defects WHERE projectId = $p', { p: p.id });
  const defByTc = {};
  for (const d of defects) (defByTc[d.testCaseId] = defByTc[d.testCaseId] || []).push(d);
  const tree = stories.map((s) => ({
    key: s.key, summary: s.summary, status: s.status, sprint: s.sprint, url: s.url,
    scenarios: scenarios.filter((sc) => sc.storyKey === s.key).map((sc) => ({
      ...sc,
      tests: tests.filter((t) => t.scenarioId === sc.id).map((t) => ({ ...t, execution: lastResults[t.id] || null, defects: defByTc[t.id] || [] })),
    })),
  }));
  const executed = tests.filter((t) => t.lastResult).length;
  const metrics = {
    storiesTotal: stories.length,
    storiesCovered: stories.filter((s) => tests.some((t) => t.storyKey === s.key)).length,
    testsGenerated: tests.length,
    testsExecuted: executed,
    passed: tests.filter((t) => t.lastResult === 'passed').length,
    failed: tests.filter((t) => t.lastResult === 'failed').length,
    blocked: tests.filter((t) => t.lastResult === 'blocked').length,
    defectsCreated: defects.length,
    defectsResolved: defects.filter((d) => /resolved|closed|done/i.test(d.status)).length,
  };
  metrics.coveragePct = metrics.storiesTotal ? Math.round((metrics.storiesCovered / metrics.storiesTotal) * 1000) / 10 : 0;
  metrics.executionPct = tests.length ? Math.round((executed / tests.length) * 1000) / 10 : 0;
  return { metrics, tree };
});

// ── Regression impact ──
route('POST', '/api/regression/impact', (ctx) => {
  const p = projectFrom(ctx);
  const objects = new Set((ctx.body.objects || []).map(String));
  const endpoints = (ctx.body.endpoints || []).map(String);
  if (ctx.body.storyKey) {
    const s = repo.one('stories', 'projectId = $p AND key = $k', { p: p.id, k: ctx.body.storyKey });
    if (s) {
      const text = `${s.summary} ${s.description} ${s.acceptanceCriteria}`;
      for (const o of all('SELECT DISTINCT object FROM test_cases WHERE projectId = $p AND object IS NOT NULL', { p: p.id })) if (new RegExp(`\\b${o.object}\\b`, 'i').test(text)) objects.add(o.object);
    }
  }
  const tests = repo.find('test_cases', "projectId = $p AND status != 'draft'", { p: p.id }, 'ORDER BY seq');
  const order = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const impacted = tests.filter((t) => objects.has(t.object) || endpoints.some((e) => t.endpoint.includes(e)) || (t.tags || []).includes('regression') && objects.has(t.object))
    .map((t) => ({ id: t.id, title: t.title, object: t.object, priority: t.priority, testType: t.testType, lastResult: t.lastResult, reason: objects.has(t.object) ? `Touches ${t.object}` : 'Matches changed endpoint' }))
    .sort((a, b) => order[a.priority] - order[b.priority]);
  // Always include the P0 regression pack so critical paths are re-verified.
  const p0 = tests.filter((t) => t.priority === 'P0' && (t.tags || []).includes('regression') && !impacted.some((x) => x.id === t.id)).map((t) => ({ id: t.id, title: t.title, object: t.object, priority: t.priority, testType: t.testType, lastResult: t.lastResult, reason: 'P0 regression pack' }));
  return { objects: [...objects], impacted: [...impacted, ...p0], label: 'RECOMMENDED' };
});

module.exports = { upsertStory, storyCoverage, proposeSuite, refreshStory, INPUT_SOURCES, normalizeInputSource, ensureDocStory, requestedStoryKeys };
