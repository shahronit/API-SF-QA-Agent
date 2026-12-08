'use strict';
const crypto = require('node:crypto');
const { repo, now } = require('../db');
const { isMaskedValue, MASK } = require('../lib/mask');

function shape(row) {
  if (!row) return row;
  return { ...row, values: row.envValues || row.values || [] };
}

const PRIVATE_KEY = /token|secret|pass(word|wd)?|pwd|(^|[_-])pw$|key|authorization|refresh|client[_-]?id|apikey|credential|verifier|cookie|session|jwt/i;

/** Keys (and values) that stay out of downloads and screens: credentials, tokens, logins and e-mail addresses. */
function isPrivate(key, value) {
  if (PRIVATE_KEY.test(String(key || ''))) return true;
  const v = String(value == null ? '' : value);
  return /^[^@\s{}]+@[^@\s{}]+\.[^@\s{}]+$/.test(v) || /^ey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(v);
}

/**
 * Environment as the Connections screen shows it: every key with Set / Empty,
 * plain settings with their value, private values withheld.
 */
function checklist(row) {
  const env = shape(row);
  if (!env) return env;
  return {
    id: env.id,
    name: env.name,
    isActive: Boolean(env.isActive),
    updatedAt: env.updatedAt,
    values: normalizeValues(env.values).map((v) => {
      const trimmed = v.value.trim();
      const hidden = v.secret || isPrivate(v.key, v.value);
      const set = Boolean(trimmed) && !/^\{\{[^}]+\}\}$/.test(trimmed);
      // A sentence where a credential belongs ("The private client secret…") is a Postman description, not a value.
      const placeholder = set && /secret|client[_-]?id|pass(word)?$|(^|[_-])pw$/i.test(v.key) && /\s/.test(trimmed);
      return { key: v.key, enabled: v.enabled, hidden, set, placeholder, value: hidden ? '' : v.value };
    }),
  };
}

function normalizeValues(values) {
  const rows = Array.isArray(values) ? values : Object.entries(values || {}).map(([key, value]) => ({ key, value, enabled: true, secret: false }));
  return rows.map((v) => ({
    key: String((v && v.key) || '').trim(),
    // Trim so a pasted secret (trailing newline or space) is stored as the credential, not as description text.
    value: v && v.value !== undefined && v.value !== null ? String(v.value).trim() : '',
    enabled: v && v.enabled === false ? false : true,
    secret: Boolean(v && (v.secret || v.type === 'secret')),
  })).filter((v) => v.key);
}

/** Postman often stores the field description ("The private client secret…") as the value. */
function isDescriptionCredential(key, value) {
  const s = String(value == null ? '' : value).trim();
  if (!s || !/\s/.test(s)) return false;
  return /secret|client[_-]?id|pass(word)?$|(^|[_-])pw$|token|authorization|credential/i.test(String(key || ''));
}

function valuesToMap(values) {
  const out = {};
  for (const v of normalizeValues(values)) {
    if (!v.enabled) continue;
    // Mask glyphs left from a Save after the API masked the response are not real secrets.
    if (isMaskedValue(v.value)) continue;
    // Description sentences are not credentials — omit so SLAS/.env fallbacks can fill in.
    if (isDescriptionCredential(v.key, v.value)) continue;
    out[v.key] = v.value;
  }
  return out;
}

function list(projectId) {
  return repo.find('http_environments', 'projectId = $p', { p: projectId }, 'ORDER BY name').map(shape);
}

function active(projectId) {
  if (!projectId) return null;
  return shape(repo.one('http_environments', 'projectId = $p AND isActive = 1', { p: projectId }))
    || list(projectId)[0]
    || null;
}

function setActive(projectId, id) {
  for (const e of list(projectId)) repo.update('http_environments', e.id, { isActive: e.id === id ? 1 : 0, updatedAt: now() });
  return shape(repo.get('http_environments', id));
}

function create(projectId, body) {
  if (body.isActive) {
    for (const e of list(projectId)) repo.update('http_environments', e.id, { isActive: 0 });
  }
  const row = {
    id: crypto.randomUUID(),
    projectId,
    name: body.name || 'Environment',
    envValues: normalizeValues(body.values || body.envValues || []),
    isActive: body.isActive ? 1 : (list(projectId).length ? 0 : 1),
    createdAt: now(),
    updatedAt: now(),
  };
  repo.insert('http_environments', row);
  return shape(row);
}

function update(id, patch) {
  const row = repo.get('http_environments', id);
  if (!row) return null;
  let envValues = row.envValues;
  if (patch.values !== undefined || patch.envValues !== undefined) {
    // A row sent with `keep: true` leaves the stored value as it is (the editor never receives hidden values).
    const stored = new Map(normalizeValues(row.envValues).map((v) => [v.key, v]));
    const incoming = patch.values || patch.envValues;
    const rows = Array.isArray(incoming) ? incoming.map((v) => {
      if (!v) return v;
      const key = String(v.origKey || v.key || '').trim();
      const old = stored.get(key);
      // keep: true, empty private fields, or mask glyphs from a previous API response — leave the stored secret alone.
      const blankOrMask = !String(v.value == null ? '' : v.value).trim() || isMaskedValue(v.value) || v.value === MASK;
      if (v.keep || (old && blankOrMask && (v.secret || isPrivate(key, old.value) || isPrivate(key, v.value)))) {
        return old ? { ...v, value: old.value, secret: v.secret === undefined ? old.secret : v.secret } : v;
      }
      return v;
    }) : incoming;
    envValues = normalizeValues(rows);
  }
  const name = patch.name !== undefined && String(patch.name).trim() ? String(patch.name).trim() : row.name;
  const next = { name, envValues, updatedAt: now() };
  repo.update('http_environments', id, next);
  if (patch.isActive) setActive(row.projectId, id);
  return shape(repo.get('http_environments', id));
}

function duplicate(id) {
  const row = repo.get('http_environments', id);
  if (!row) return null;
  return create(row.projectId, { name: `${row.name} copy`, values: shape(row).values, isActive: false });
}

function remove(id) {
  const row = repo.get('http_environments', id);
  if (!row) return null;
  repo.remove('http_environments', id);
  if (row.isActive) {
    const rest = list(row.projectId);
    if (rest[0]) setActive(row.projectId, rest[0].id);
  }
  return { deleted: true };
}

/**
 * Store a Postman environment. `targetId` overwrites that stored environment (name and values);
 * without it the environment with the same name is replaced, or a new one is created.
 */
function fromPostman(projectId, env, { targetId } = {}) {
  let doc = env;
  if (typeof doc === 'string') doc = JSON.parse(doc);
  if (doc && doc.environment) doc = doc.environment;
  const values = (doc.values || doc.variable || []).map((v) => {
    const key = v.key || v.name;
    const secret = v.type === 'secret' || PRIVATE_KEY.test(String(key || ''));
    return {
      key,
      value: v.value === undefined || v.value === null ? '' : String(v.value),
      enabled: v.enabled !== false && v.disabled !== true,
      secret,
    };
  });
  const name = doc.name || 'Imported';
  const target = targetId ? repo.get('http_environments', targetId) : null;
  if (target && target.projectId === projectId) {
    // Overwriting one environment with a file named like another: keep the stored name so two files never share a name.
    const clash = list(projectId).some((e) => e.id !== target.id && String(e.name).toLowerCase() === String(name).toLowerCase());
    return update(target.id, { name: clash ? target.name : name, values, isActive: true });
  }
  const existing = list(projectId).find((e) => String(e.name).toLowerCase() === String(name).toLowerCase());
  if (existing) return update(existing.id, { name, values, isActive: true });
  return create(projectId, { name, values, isActive: true });
}

function toPostman(env, project) {
  return {
    id: env.id,
    name: env.name || (project ? `${project.name} — ${project.environment}` : 'Environment'),
    values: normalizeValues(shape(env).values).map((v) => {
      const hide = v.secret || isPrivate(v.key, v.value);
      return { key: v.key, value: hide ? '' : v.value, type: hide ? 'secret' : 'default', enabled: v.enabled };
    }),
    _postman_variable_scope: 'environment',
  };
}

function collectionVars(collection) {
  const body = (collection && collection.content) || collection || {};
  const vars = body.variable || [];
  return valuesToMap(vars.map((v) => ({ key: v.key, value: v.value, enabled: v.disabled !== true && v.enabled !== false })));
}

function mergeVars({ project, environment, collection, local }) {
  const td = (project && project.testDataConfig && project.testDataConfig.variables) || {};
  return {
    ...td,
    ...collectionVars(collection),
    ...valuesToMap(environment && environment.values),
    ...(local || {}),
  };
}

module.exports = {
  normalizeValues, valuesToMap, isPrivate, isDescriptionCredential, checklist, list, active, setActive, create, update, duplicate, remove,
  fromPostman, toPostman, collectionVars, mergeVars,
};
