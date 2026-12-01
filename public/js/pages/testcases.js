/* Test cases: filterable list, bulk actions, editor drawer, history and automation preview. */
(() => {
  const QA = window.QA;
  const { h, raw, ic, fmt, badge, prov, pri, method, on, errorBox, loading, empty, toast, toastError, withBusy, esc, json, drawer, confirm } = QA.ui;
  const C = QA.components;
  const api = QA.api;

  QA.pages.testcases = {
    render(view, ctx) {
      const p = QA.state.project;
      if (!p) { view.innerHTML = String(C.projectRequired()); return null; }
      QA.router.setCrumbs([{ label: 'Test Cases' }]);
      const m = QA.state.meta;
      view.innerHTML = String(h`${C.pageHead('Tests', `API tests for ${p.name}. Tick rows to run a subset, or open a row to edit it.`,
        h`<button class="btn" data-act="new">${ic('plus')} New test</button><button class="btn" data-act="sequence">${ic('list')} Edit sequence</button><button class="btn primary" data-act="run">${ic('play')} Run selected</button>`)}
        ${C.pageIntro({ what: 'Every imported, generated or hand-written API test for this project. Imported collection requests are ready to run — they do not wait for generate/approve.', next: 'Runs follow test case number order (TC-00001, then TC-00002). Tick rows and Run selected to keep that order, or Edit sequence to change it. Saving a sequence is what Test an API uses after that.' })}
        <div class="card" style="margin-bottom:12px" data-bulk hidden><div class="card-body row wrap" style="gap:10px;padding:10px 14px">
          <b data-selcount></b><span class="spacer"></span>
          <button class="btn sm primary" data-bulk-act="run">${ic('play')} Run selected</button>
          <button class="btn sm" data-bulk-act="sequence">${ic('list')} Edit sequence</button>
          <button class="btn sm" data-bulk-act="link">${ic('jira')} Attach to ticket</button>
          <select class="select" data-bulk-act="priority" aria-label="Set priority" style="height:28px"><option value="">Set priority…</option>${m.priorities.map((x) => h`<option>${x}</option>`)}</select>
          <select class="select" data-bulk-act="status" aria-label="Set status" style="height:28px"><option value="">Set status…</option>${['ready', 'draft', 'disabled'].map((x) => h`<option>${x}</option>`)}</select>
          <button class="btn sm danger-outline" data-bulk-act="delete">${ic('trash')} Delete</button></div></div>
        <div data-list></div>`);

      const f = ctx.query;
      const list = C.listController(view.querySelector('[data-list]'), {
        sort: p.sequenceCustom ? 'seq' : 'id', dir: 'ASC', selectable: true, q: f.q || '', searchPlaceholder: 'Search id, title, endpoint or story',
        filters: { tag: f.tag || '', priority: f.priority || '', testType: f.testType || '', lastResult: f.lastResult || '', apiType: f.apiType || '', status: f.status || '', label: f.label || '', storyKey: f.storyKey || '', scenarioId: f.scenarioId || '' },
        toolbar: (s) => h`${C.chipGroup('priority', m.priorities, (s.filters.priority || '').split(','))}
          ${C.chipGroup('tag', [{ value: 'imported', label: 'Imported' }], (s.filters.tag || '').split(','))}
          <select class="select" data-filter="testType" aria-label="Test type"><option value="">All types</option>${m.testTypes.map((x) => h`<option ${s.filters.testType === x ? 'selected' : ''}>${x}</option>`)}</select>
          <select class="select" data-filter="lastResult" aria-label="Last result"><option value="">Any result</option>${['passed', 'failed', 'blocked', 'skipped'].map((x) => h`<option ${s.filters.lastResult === x ? 'selected' : ''}>${x}</option>`)}</select>
          <select class="select" data-filter="label" aria-label="Provenance"><option value="">Any provenance</option>${['VERIFIED', 'ASSUMED', 'RECOMMENDED'].map((x) => h`<option ${s.filters.label === x ? 'selected' : ''}>${x}</option>`)}</select>
          <select class="select" data-filter="status" aria-label="Status"><option value="">Any status</option>${['ready', 'draft', 'disabled'].map((x) => h`<option ${s.filters.status === x ? 'selected' : ''}>${x}</option>`)}</select>
          ${s.filters.storyKey ? h`<span class="chip on">Story ${s.filters.storyKey}</span>` : ''}${s.filters.scenarioId ? h`<span class="chip on">Scenario ${s.filters.scenarioId}</span>` : ''}`,
        fetch: (q) => api.get(`/api/testcases${api.qs({ projectId: p.id, ...q })}`),
        rowAttrs: (r) => `data-id="${esc(r.id)}"`,
        onRow: (r) => openEditor(r.id, list),
        onSelect: (s) => { const b = view.querySelector('[data-bulk]'); b.hidden = !s.selected.size; view.querySelector('[data-selcount]').textContent = `${s.selected.size} selected`; },
        emptyState: (s) => (s.q || Object.values(s.filters).some(Boolean) ? empty({ title: 'No test cases match', text: 'Clear the search or filters. Imported collection tests are listed here without approve.' }) : empty({ icon: 'wand', title: 'No test cases yet', text: 'Import a Postman collection to run tests immediately, or generate from a Jira ticket (that path still needs review and approve).', action: h`<a class="btn primary" href="/automation" data-link>${ic('upload')} Import collection</a><a class="btn" href="/stories" data-link>${ic('jira')} Generate from a story</a>` })),
        columns: [
          { key: 'id', label: 'Test case', sortable: true, render: (r) => h`<span class="mono small">${r.id}</span>` },
          { key: 'title', label: 'Test case', sortable: true, render: (r) => h`<div class="cell-title">${r.title}</div><div class="cell-sub">${C.endpoint(r.method, r.endpoint)}</div>` },
          { key: 'storyKey', label: 'Story', sortable: true, render: (r) => h`${r.storyKey ? h`<a href="/stories/${r.storyKey}" data-link class="small">${r.storyKey}</a>` : '–'}${(r.tags || []).includes('imported') ? h` <span class="tag">imported</span>` : ''}` },
          { key: 'testType', label: 'Type', sortable: true, render: (r) => h`<span class="small">${r.testType}</span>` },
          { key: 'priority', label: 'Pri', sortable: true, render: (r) => pri(r.priority) },
          { key: 'label', label: 'Provenance', render: (r) => prov(r.label) },
          { key: 'status', label: 'Status', sortable: true, render: (r) => badge(r.status) },
          { key: 'lastResult', label: 'Last result', sortable: true, render: (r) => (r.lastResult ? h`${badge(r.lastResult)}<div class="cell-sub">${fmt.ago(r.lastRunAt)} · ${fmt.ms(r.lastResponseMs)}</div>` : h`<span class="faint small">Not run</span>`) },
        ],
      });

      on(view, 'click', '[data-act=run]', () => (list.state.selected.size ? openSequence(list, [...list.state.selected]) : C.runDialog()));
      on(view, 'click', '[data-act=sequence]', () => openSequence(list, list.state.selected.size ? [...list.state.selected] : null));
      on(view, 'click', '[data-act=new]', () => openEditor(null, list));
      on(view, 'click', '[data-bulk-act=run]', () => openSequence(list, [...list.state.selected]));
      on(view, 'click', '[data-bulk-act=sequence]', () => openSequence(list, [...list.state.selected]));
      on(view, 'change', 'select[data-bulk-act]', async (e, el) => {
        const field = el.dataset.bulkAct; const value = el.value; el.value = '';
        if (!value) return;
        try { const r = await api.post(`/api/testcases/bulk?projectId=${p.id}`, { ids: [...list.state.selected], [field]: value }); toast(`${r.updated} test cases updated.`, 'ok'); list.reload(); } catch (err) { toastError(err); }
      });
      on(view, 'click', '[data-bulk-act=link]', () => linkSelected(list, p));
      on(view, 'click', '[data-bulk-act=delete]', async () => {
        const n = list.state.selected.size;
        const ok = await confirm({ title: `Delete ${n} test cases?`, message: 'Execution history is kept, but the test cases are removed from future runs.', confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        try { await api.post(`/api/testcases/bulk?projectId=${p.id}`, { ids: [...list.state.selected], delete: true }); list.state.selected.clear(); view.querySelector('[data-bulk]').hidden = true; toast(`${n} test cases deleted.`, 'warn'); list.reload(); } catch (err) { toastError(err); }
      });
      if (f.id) openEditor(f.id, list);
      return null;
    },
  };

  const { modal } = QA.ui;
  const J = (v) => (v === undefined || v === null ? '' : JSON.stringify(v, null, 2));
  async function loadCases(p) {
    const items = [];
    for (let page = 1; page <= 30; page++) {
      const r = await api.get(`/api/testcases${api.qs({ projectId: p.id, pageSize: 200, page, sort: p.sequenceCustom ? 'seq' : 'id', dir: 'ASC' })}`);
      items.push(...(r.items || []));
      if (!r.pages || page >= r.pages) break;
    }
    return items;
  }

  function openSequence(listCtrl, ids) {
    const p = QA.state.project;
    let rows = [];
    let catalog = [];
    let deps = true;
    const caseNum = (id) => { const m = String(id || '').match(/(\d+)\s*$/); return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER; };
    const byCase = (a, b) => caseNum(a.id) - caseNum(b.id) || String(a.id).localeCompare(String(b.id));
    const byOrder = (a, b) => (p.sequenceCustom ? ((a.seq ?? 0) - (b.seq ?? 0) || byCase(a, b)) : byCase(a, b));
    const paint = (el) => {
      const ol = el.querySelector('[data-seq]');
      const add = el.querySelector('[data-add]');
      const have = new Set(rows.map((t) => t.id));
      const choices = catalog.filter((t) => t.status !== 'disabled' && !have.has(t.id)).sort(byCase);
      ol.innerHTML = String(rows.length
        ? h`${rows.map((t) => h`<li data-id="${esc(t.id)}">
            <span class="mono small seq-num">${t.id}</span>
            <span class="seq-title">${method(t.method)} <b>${t.title}</b><div class="cell-sub mono small">${fmt.shortPath(t.endpoint)}</div></span>
            <button type="button" class="btn xs" data-move="up" ${rows[0] && rows[0].id === t.id ? 'disabled' : ''}>Up</button>
            <button type="button" class="btn xs" data-move="down" ${rows[rows.length - 1] && rows[rows.length - 1].id === t.id ? 'disabled' : ''}>Down</button>
            <button type="button" class="btn xs" data-remove>Remove</button>
          </li>`)}`
        : h`<li class="small muted">No cases in this sequence yet. Add one above.</li>`);
      add.innerHTML = String(h`<option value="">Add a test case…</option>${choices.map((t) => h`<option value="${t.id}">${t.id} · ${t.title}</option>`)}`);
      for (const btn of el.querySelectorAll('[data-save], [data-go]')) btn.disabled = !rows.length;
    };
    modal({
      title: 'Run sequence',
      size: 'wide',
      subtitle: `${p.name}. ${p.sequenceCustom ? 'This project has a saved sequence.' : 'Default order is the test case number.'} Save a change so Test an API uses it.`,
      body: h`<div class="stack">
        <p class="small muted">Cases start in test case number order, such as TC-00001 then TC-00002. Move, add, or remove them for this run. A setup call that is not in this list still runs just before the first case that needs a value it returns. Saving makes this the project sequence; cases you leave out stay after it.</p>
        <label class="check-row"><input type="checkbox" name="deps" checked> Include setup calls that are missing from this list</label>
        <select class="select" data-add aria-label="Add a test case"><option value="">Loading…</option></select>
        <ol class="seq-list" data-seq></ol>
      </div>`,
      foot: h`<button class="btn" data-close>Cancel</button><button class="btn" data-save disabled>Save as project sequence</button><button class="btn primary" data-go disabled>${ic('play')} Run this order</button>`,
      onMount(el, close) {
        on(el, 'click', '[data-move]', (e, btn) => {
          const id = btn.closest('[data-id]').dataset.id;
          const i = rows.findIndex((t) => t.id === id);
          const j = btn.dataset.move === 'up' ? i - 1 : i + 1;
          if (i < 0 || j < 0 || j >= rows.length) return;
          const [item] = rows.splice(i, 1);
          rows.splice(j, 0, item);
          paint(el);
        });
        on(el, 'click', '[data-remove]', (e, btn) => {
          rows = rows.filter((t) => t.id !== btn.closest('[data-id]').dataset.id);
          paint(el);
        });
        on(el, 'change', '[data-add]', (e, sel) => {
          const t = catalog.find((x) => x.id === sel.value);
          sel.value = '';
          if (!t || rows.some((r) => r.id === t.id)) return;
          rows.push(t);
          paint(el);
        });
        on(el, 'change', '[name=deps]', (e, box) => { deps = box.checked; });
        el.querySelector('[data-save]').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
          if (!rows.length) { toast('Add at least one test case.', 'warn'); return; }
          try {
            const r = await api.post(`/api/testcases/reorder?projectId=${encodeURIComponent(p.id)}`, { ids: rows.map((t) => t.id) });
            toast(`Project sequence saved. Test an API follows these ${rows.length} case(s), then the other ${Math.max(0, r.updated - rows.length)}.`, 'ok');
            p.sequenceCustom = 1;
            if (QA.state.project && QA.state.project.id === p.id) QA.state.project.sequenceCustom = 1;
            if (listCtrl && listCtrl.state) { listCtrl.state.sort = 'seq'; listCtrl.state.dir = 'ASC'; }
            if (listCtrl) listCtrl.reload();
          } catch (err) { toastError(err, 'Sequence not saved'); }
        }));
        el.querySelector('[data-go]').addEventListener('click', async (e) => {
          if (!rows.length) { toast('Add at least one test case.', 'warn'); return; }
          const order = rows.map((t) => t.id);
          const run = await C.startRun({
            testCaseIds: order,
            order,
            resolveDependencies: deps,
            includeDrafts: rows.some((t) => t.status === 'draft'),
            label: `${order.length} in sequence`,
          }, e.currentTarget);
          if (run) close();
        });
        loadCases(p).then((items) => {
          catalog = items;
          const usable = catalog.filter((t) => t.status !== 'disabled');
          const wanted = ids && ids.length ? new Set(ids) : null;
          rows = (wanted ? usable.filter((t) => wanted.has(t.id)) : usable.filter((t) => t.status !== 'draft')).sort(byOrder);
          paint(el);
        }).catch((err) => { el.querySelector('[data-seq]').innerHTML = String(errorBox(err)); });
      },
    });
  }

  function linkSelected(list, p) {
    const ids = [...list.state.selected];
    if (!ids.length) { toast('Select at least one test case.', 'warn'); return; }
    modal({
      title: 'Attach tests to a Jira ticket',
      subtitle: `${ids.length} selected test(s). They stay runnable; this only stores the story key.`,
      body: h`<label class="field"><span>Jira ticket</span>
        <input class="input mono" name="storyKey" list="link-story-keys" placeholder="${p.jiraProjectKey || 'PROJ'}-123" autocomplete="off">
        <datalist id="link-story-keys"></datalist>
        <small>The ticket must already be on this project. Leave empty and save to unlink.</small></label>`,
      foot: h`<button class="btn" data-close>Cancel</button><button class="btn primary" data-go>Attach</button>`,
      onMount(el, close) {
        api.get(`/api/stories${api.qs({ projectId: p.id, pageSize: 100 })}`).then((r) => {
          const dl = el.querySelector('#link-story-keys');
          if (!dl) return;
          dl.innerHTML = String(h`${(r.items || []).map((s) => h`<option value="${s.key}">${s.summary || s.key}</option>`)}`);
        }).catch(() => {});
        el.querySelector('[data-go]').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
          const storyKey = (el.querySelector('[name=storyKey]').value || '').trim().toUpperCase();
          try {
            const r = await api.post(`/api/testcases/bulk?projectId=${p.id}`, { ids, storyKey: storyKey || null });
            close();
            toast(storyKey ? `Attached ${r.updated} test(s) to ${storyKey}.` : `Unlinked ${r.updated} test(s).`, 'ok');
            list.reload();
          } catch (err) { toastError(err, 'Not attached'); }
        }));
      },
    });
  }
  function importedExtra(ex) {
    if (!ex || typeof ex !== 'object') return '';
    const bits = [
      ex.folder ? ['Folder', ex.folder] : null,
      ex.originalUrl ? ['Original URL', ex.originalUrl] : null,
      ex.bodyMode ? ['Body mode', ex.bodyMode] : null,
      ex.collectionName ? ['Collection', ex.collectionName] : null,
      ex.auth && ex.auth.type ? ['Auth type', ex.auth.type] : null,
    ].filter(Boolean);
    const block = (title, value) => value ? h`<label class="field full"><span>${title}</span><pre class="code" style="max-height:180px;overflow:auto">${typeof value === 'string' ? value : J(value)}</pre></label>` : '';
    return h`<div class="callout info mt" style="display:block"><div class="small wrap"><b>Imported request details</b>
      ${bits.length ? C.kv(bits) : ''}
      ${block('Form data', ex.formData)}
      ${block('URL-encoded body', ex.urlencoded)}
      ${block('GraphQL', ex.graphql)}
      ${block('Pre-request script', ex.preRequest)}
      ${block('Tests script', ex.tests)}
      ${block('Examples', ex.examples)}
      ${ex.description ? h`<p class="small mt wrap">${ex.description}</p>` : ''}
    </div></div>`;
  }
  function parseJson(text, label, fallback) {
    if (!String(text).trim()) return fallback;
    try { return JSON.parse(text); } catch (e) { throw Object.assign(new Error(`${label} is not valid JSON: ${e.message}`), { info: { action: `Fix the JSON in the ${label} field.` } }); }
  }

  async function openEditor(id, list) {
    const p = QA.state.project;
    const m = QA.state.meta;
    const d = drawer({ title: id ? `Test case ${id}` : 'New test case', body: loading(10), foot: h``, width: 900, onClose: () => QA.router.setQuery({ id: '' }) });
    let t;
    try {
      t = id ? await api.get(`/api/testcases/${encodeURIComponent(id)}`) : { method: 'GET', endpoint: '/services/data/v{{apiVersion}}/', apiType: 'REST', auth: 'default', testType: 'Functional', priority: '', status: 'ready', label: 'ASSUMED', headers: {}, query: {}, assertions: [{ type: 'status', op: 'eq', expected: 200 }], extract: [], tags: [], history: [], defects: [] };
    } catch (e) { d.setBody(errorBox(e)); return; }
    if (id) QA.router.setQuery({ id });
    let tab = 'definition';
    const readonly = QA.api.snapshot;
    const TABS = [{ id: 'definition', label: 'Definition' }, { id: 'request', label: 'Request' }, { id: 'assertions', label: 'Assertions', n: (t.assertions || []).length }, { id: 'validation', label: 'Salesforce validation' }, ...(id ? [{ id: 'history', label: 'History', n: t.history.length }, { id: 'automation', label: 'Automation' }] : [])];
    const pr = t.priorityReason;

    d.el.querySelector('#d-title').textContent = id ? `${t.id} · ${t.title}` : 'New test case';
    d.setBody(h`<div data-ttabs>${C.tabs(TABS, tab)}</div>
      <form data-form autocomplete="off">
      <div data-p="definition">
        <div class="form-grid">
          <label class="field full"><span>Title</span><input class="input" name="title" value="${t.title || ''}" required></label>
          <label class="field"><span>Test type</span><select class="select" name="testType">${m.testTypes.map((x) => h`<option ${t.testType === x ? 'selected' : ''}>${x}</option>`)}</select></label>
          <label class="field"><span>Priority</span><select class="select" name="priority">${!id ? h`<option value="">Calculate automatically</option>` : ''}${m.priorities.map((x) => h`<option ${t.priority === x ? 'selected' : ''}>${x}</option>`)}</select></label>
          <label class="field"><span>Status</span><select class="select" name="status">${['ready', 'draft', 'disabled'].map((x) => h`<option ${t.status === x ? 'selected' : ''}>${x}</option>`)}</select></label>
          <label class="field"><span>Sequence</span><input class="input" type="number" name="seq" min="0" step="1" value="${t.seq ?? ''}"><small>Runs follow the test case number until you save a sequence. After that, a lower number here runs earlier.</small></label>
          <label class="field"><span>Provenance</span><select class="select" name="label">${['ASSUMED', 'RECOMMENDED', 'VERIFIED'].map((x) => h`<option ${t.label === x ? 'selected' : ''}>${x}</option>`)}</select><small>VERIFIED requires confirming metadata against a live org.</small></label>
          <label class="field"><span>Story key</span><input class="input mono" name="storyKey" value="${t.storyKey || ''}"></label>
          <label class="field"><span>Salesforce object</span><input class="input mono" name="object" value="${t.object || ''}"></label>
          <label class="field full"><span>Tags (comma separated)</span><input class="input" name="tags" value="${(t.tags || []).join(', ')}"></label>
          <label class="field full"><span>Description</span><textarea class="input" rows="3" name="description">${t.description || ''}</textarea></label>
        </div>
        ${pr && pr.factors ? h`<div class="card mt"><div class="card-head"><h2>Why ${pr.priority}?</h2><span class="small muted">score ${pr.score} of 100</span></div><div class="card-body">${raw(QA.charts.hbars({ items: Object.entries(pr.factors).map(([k, v]) => ({ label: k.replace(/([A-Z])/g, ' $1').toLowerCase(), value: v, max: 3, display: `${v}/3 × weight ${pr.weights[k]}` })) }))}</div></div>` : ''}
        ${t.defects && t.defects.length ? h`<div class="callout error mt">${ic('bug')}<div class="small">Linked defects: ${t.defects.map((x) => h`<a href="${x.url}" target="_blank" rel="noopener">${x.key}</a> (${x.status}) `)}</div></div>` : ''}
      </div>
      <div data-p="request" class="hidden"><div class="form-grid">
        <label class="field"><span>Method</span><select class="select" name="method">${['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD'].map((x) => h`<option ${t.method === x ? 'selected' : ''}>${x}</option>`)}</select></label>
        <label class="field"><span>API type</span><select class="select" name="apiType">${m.apiTypes.map((x) => h`<option ${t.apiType === x ? 'selected' : ''}>${x}</option>`)}</select></label>
        <label class="field full"><span>Endpoint</span><input class="input mono" name="endpoint" value="${t.endpoint || ''}" required><small>Path starting with <code>/</code>, an http(s) URL, or a template such as <code>{{baseUrl}}/v1/orders</code>. Never paste tokens.</small></label>
        <label class="field"><span>Authentication</span><select class="select" name="auth">${[['default', 'Project integration user'], ['lowpriv', 'Low-privilege user'], ['none', 'No token (negative)'], ['invalid', 'Invalid token (negative)']].map(([v, l]) => h`<option value="${v}" ${t.auth === v ? 'selected' : ''}>${l}</option>`)}</select></label>
        <label class="field"><span>Timeout (ms)</span><input class="input" type="number" min="100" name="timeoutMs" value="${t.timeoutMs || ''}" placeholder="30000"></label>
        <label class="field"><span>Headers (JSON)</span><textarea class="input mono" rows="5" name="headers" spellcheck="false">${J(t.headers || {})}</textarea><small>Authorization is injected from the secret store and is rejected here.</small></label>
        <label class="field"><span>Query parameters (JSON)</span><textarea class="input mono" rows="5" name="query" spellcheck="false">${J(t.query || {})}</textarea></label>
        <label class="field full"><span>Body (JSON)</span><textarea class="input mono" rows="10" name="body" spellcheck="false">${J(t.body)}</textarea></label>
        ${t.bodyRaw ? h`<label class="field full"><span>Raw body (XML/CSV)</span><textarea class="input mono" rows="8" name="bodyRaw" spellcheck="false">${t.bodyRaw}</textarea></label>` : ''}
        <label class="field full"><span>Extract variables (JSON)</span><textarea class="input mono" rows="3" name="extract" spellcheck="false">${J(t.extract || [])}</textarea><small>e.g. <code>[{"var":"accountId","path":"$.id"}]</code></small></label>
        ${t.extra ? importedExtra(t.extra) : ''}
        <label class="field full"><span>Extra (JSON)</span><textarea class="input mono" rows="8" name="extra" spellcheck="false">${t.extra ? J(t.extra) : ''}</textarea><small>Imported form data, GraphQL, scripts, auth and examples. Saving updates the case used at run time.</small></label>
      </div></div>
      <div data-p="assertions" class="hidden"><label class="field"><span>Assertions (JSON array)</span><textarea class="input mono" rows="18" name="assertions" spellcheck="false">${J(t.assertions || [])}</textarea>
        <small>Types: status, jsonpath, header, responseTime, sfError, schema, bodyContains. Operators: eq, neq, in, exists, notExists, contains, notContains, matches, type, lt, lte, gt, gte.</small></label></div>
      <div data-p="validation" class="hidden"><label class="field"><span>Salesforce data validation (JSON)</span><textarea class="input mono" rows="12" name="sfValidation" spellcheck="false">${J(t.sfValidation)}</textarea>
        <small>Compares the API request with the persisted record, e.g. <code>{"object":"Account","idVar":"accountId","expected":{"Rating":"{{req.Rating}}"}}</code>. Leave empty to skip.</small></label>
        <label class="field mt"><span>Cleanup (JSON)</span><textarea class="input mono" rows="3" name="cleanup" spellcheck="false">${J(t.cleanup)}</textarea><small>Records created by this test are deleted after the run (never in Production).</small></label></div>
      </form>
      <div data-p="history" class="hidden">${id ? QA.ui.table({ rows: t.history, rowAttrs: (r) => `data-res="${esc(r.id)}"`, emptyState: empty({ icon: 'clock', title: 'Never executed' }), columns: [
        { key: 'startedAt', label: 'When', render: (r) => fmt.date(r.startedAt) }, { key: 'runId', label: 'Execution', render: (r) => h`<a href="/execution/${r.runId}" data-link class="mono small">${r.runId}</a>` },
        { key: 'status', label: 'Result', render: (r) => badge(r.status) }, { key: 'statusCode', label: 'HTTP', render: (r) => C.statusCode(r.statusCode) }, { key: 'responseMs', label: 'Time', cls: 'num', render: (r) => fmt.ms(r.responseMs) }, { key: 'defectKey', label: 'Defect' },
      ] }) : ''}</div>
      <div data-p="automation" class="hidden" data-auto><p class="small muted">Generates a Postman item for this test with pre-request OAuth from environment variables (no hardcoded secrets) and a Newman command.</p><button class="btn" data-act="automate">${ic('code')} Generate automation</button></div>`);
    d.setFoot(h`${id ? h`<button class="btn danger-outline" data-act="delete">${ic('trash')} Delete</button><button class="btn" data-act="dup">${ic('copy')} Duplicate</button>` : ''}<span class="spacer"></span>${id ? h`<button class="btn" data-act="runone">${ic('play')} Run</button>` : ''}<button class="btn primary" data-act="save" ${readonly ? 'disabled' : ''}>${id ? 'Save changes' : 'Create test case'}</button>`);

    const showTab = (x) => { tab = x; d.el.querySelector('[data-ttabs]').innerHTML = String(C.tabs(TABS, tab)); d.el.querySelectorAll('[data-p]').forEach((pn) => pn.classList.toggle('hidden', pn.dataset.p !== tab)); };
    on(d.el, 'click', '[data-tab]', (e, el) => showTab(el.dataset.tab));
    on(d.el, 'click', 'tr[data-res]', (e, el) => { if (!e.target.closest('a')) C.openResult(el.dataset.res); });
    const form = d.el.querySelector('[data-form]');
    const collect = () => {
      const v = (n) => (form.elements[n] ? form.elements[n].value : undefined);
      const b = {
        title: v('title').trim(), testType: v('testType'), status: v('status'), label: v('label'), storyKey: v('storyKey').trim() || null, object: v('object').trim() || null,
        tags: v('tags').split(',').map((x) => x.trim()).filter(Boolean), description: v('description') || null,
        method: v('method'), apiType: v('apiType'), endpoint: v('endpoint').trim(), auth: v('auth'), timeoutMs: v('timeoutMs') ? Number(v('timeoutMs')) : null,
        headers: parseJson(v('headers'), 'Headers', {}), query: parseJson(v('query'), 'Query parameters', {}), body: parseJson(v('body'), 'Body', null),
        extract: parseJson(v('extract'), 'Extract variables', []), assertions: parseJson(v('assertions'), 'Assertions', []),
        sfValidation: parseJson(v('sfValidation'), 'Salesforce validation', null), cleanup: parseJson(v('cleanup'), 'Cleanup', null),
        extra: parseJson(v('extra'), 'Extra', t.extra || null),
      };
      if (form.elements.bodyRaw) b.bodyRaw = v('bodyRaw');
      if (v('priority')) b.priority = v('priority');
      if (v('seq') !== undefined && String(v('seq')).trim() !== '') {
        const n = Number(v('seq'));
        if (!Number.isFinite(n)) throw Object.assign(new Error('Sequence must be a number.'), { info: {} });
        b.seq = n;
      }
      if (!b.title) throw Object.assign(new Error('Title is required.'), { info: {} });
      return b;
    };
    on(d.el, 'click', '[data-act=save]', (e, el) => withBusy(el, async () => {
      let b;
      try { b = collect(); } catch (err) { toastError(err, 'Cannot save'); return; }
      try {
        if (b.label === 'VERIFIED' && t.label !== 'VERIFIED') {
          const ok = await confirm({ title: 'Mark as VERIFIED?', message: 'Only mark a test VERIFIED after its objects, fields and endpoint have been confirmed against a live Salesforce org (not demo or assumed metadata).', confirmLabel: 'I confirmed it against a live org' });
          if (!ok) return;
          b.confirmVerified = true;
        }
        const saved = id ? await api.put(`/api/testcases/${id}`, b) : await api.post(`/api/testcases?projectId=${p.id}`, b);
        toast(`${saved.id} ${id ? 'saved' : 'created'}.`, 'ok');
        d.close(); list.reload();
      } catch (err) { toastError(err, 'Not saved'); }
    }));
    on(d.el, 'click', '[data-act=dup]', (e, el) => withBusy(el, async () => { try { const c = await api.post(`/api/testcases/${id}/duplicate`); toast(`Duplicated as ${c.id}.`, 'ok'); d.close(); list.reload(); openEditor(c.id, list); } catch (err) { toastError(err); } }));
    on(d.el, 'click', '[data-act=delete]', async () => {
      const ok = await confirm({ title: `Delete ${id}?`, message: 'Execution history is kept for traceability.', confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await api.del(`/api/testcases/${id}`); toast(`${id} deleted.`, 'warn'); d.close(); list.reload(); } catch (err) { toastError(err); }
    });
    on(d.el, 'click', '[data-act=runone]', (e, el) => C.startRun({ testCaseIds: [id], label: `Single test ${id}` }, el));
    on(d.el, 'click', '[data-act=automate]', (e, el) => withBusy(el, async () => {
      try {
        const r = await api.post(`/api/testcases/${id}/automate`);
        d.el.querySelector('[data-auto]').innerHTML = String(h`<h3>Newman</h3><pre class="code">${r.newman}</pre><h3 class="mt">Node runner</h3><pre class="code">${r.node}</pre><h3 class="mt">Postman collection item</h3>${json(r.collection)}`);
      } catch (err) { toastError(err); }
    }));
  }
})();
