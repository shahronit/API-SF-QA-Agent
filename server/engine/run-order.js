'use strict';
/**
 * Run order. A manual sequence is kept as given. A setup case that is missing
 * from that sequence is inserted immediately before the first case that needs
 * a value it produces. Cases the user already placed are not moved.
 */

/** Numeric test case number, from an id such as TC-00042. */
function caseNumber(id) {
  const m = String(id || '').match(/(\d+)\s*$/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

/** Default run order: test case number, then the id. */
function compareCaseNumber(a, b) {
  const d = caseNumber(a && a.id) - caseNumber(b && b.id);
  return d || String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
}

/** Saved project sequences use seq. Otherwise the order is the test case number. */
function compareRunOrder(a, b, custom) {
  if (custom) {
    const d = (a.seq ?? 0) - (b.seq ?? 0);
    if (d) return d;
  }
  return compareCaseNumber(a, b);
}

function referencedNames(t) {
  const x = t.extra || {};
  const text = JSON.stringify([t.endpoint, t.body, t.bodyRaw, t.query, t.headers, t.assertions, x.auth, x.urlencoded, x.formData]);
  return [...text.matchAll(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g)].map((m) => m[1]);
}

/** Place `tests` in `order`. Ids that are not in `tests` are ignored. Tests left out of `order` follow, in their current order. */
function orderByIds(tests, order) {
  const byId = new Map(tests.map((t) => [t.id, t]));
  const seen = new Set();
  const out = [];
  for (const id of order || []) {
    const t = byId.get(String(id));
    if (t && !seen.has(t.id)) { out.push(t); seen.add(t.id); }
  }
  for (const t of tests) if (!seen.has(t.id)) out.push(t);
  return out;
}

/**
 * Insert producers that are not already in `tests` immediately before the first
 * case that references them. `producers` maps a variable name to the test that
 * produces it. Relative order of cases already in `tests` stays as given.
 */
function insertMissingProducers(tests, producers) {
  const selected = new Map(tests.map((t) => [t.id, t]));
  let guard = 0;
  let changed = true;
  while (changed && guard++ < 5000) {
    changed = false;
    for (const t of [...selected.values()]) {
      for (const name of referencedNames(t)) {
        const prod = producers[name];
        if (!prod || prod.id === t.id || selected.has(prod.id)) continue;
        const next = new Map();
        for (const [id, item] of selected) {
          if (id === t.id) next.set(prod.id, prod);
          next.set(id, item);
        }
        selected.clear();
        for (const [id, item] of next) selected.set(id, item);
        changed = true;
        break;
      }
      if (changed) break;
    }
  }
  return [...selected.values()];
}

module.exports = { caseNumber, compareCaseNumber, compareRunOrder, referencedNames, orderByIds, insertMissingProducers };
