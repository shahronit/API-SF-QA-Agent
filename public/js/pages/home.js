/* Home: one sentence, a Jira key or a shared file. The test is created, run, and shown here. */
(() => {
  const QA = window.QA;
  const { h, ic, fmt, badge, method, on, errorBox, toast, toastError } = QA.ui;
  const C = QA.components;
  const api = QA.api;
  const MAX_FILE = 2 * 1024 * 1024;
  const POLL_MS = 900;
  const MAX_ROWS = 40;
  const remembered = {}; // projectId → { text, runId, info } for this browser session

  function readFile(f) {
    return new Promise((resolve, reject) => {
      if (f.size > MAX_FILE) { reject(new Error(`${f.name} is larger than 2 MB. Share a smaller text, JSON or YAML file.`)); return; }
      const fr = new FileReader();
      fr.onload = () => resolve({ name: f.name, size: f.size, content: String(fr.result || '') });
      fr.onerror = () => reject(new Error(`${f.name} could not be read.`));
      fr.readAsText(f);
    });
  }

  const isRunning = (run) => Boolean(run.active) || run.status === 'running';

  function verdict(run, done, total) {
    if (isRunning(run)) {
      return h`<div class="callout info home-verdict"><span class="spinner" aria-hidden="true"></span><div><b>Running…</b><span class="small">${done} of ${total} done</span></div></div>`;
    }
    const parts = [run.passed ? `${run.passed} passed` : '', run.failed ? `${run.failed} failed` : '', run.blocked ? `${run.blocked} blocked` : '', run.skipped ? `${run.skipped} skipped` : ''].filter(Boolean).join(' · ');
    if (run.status === 'error') return h`<div class="callout error home-verdict" role="status">${ic('alert')}<div><b>The run stopped with an error.</b><span class="small">${parts}</span></div></div>`;
    if (total && run.passed === total) return h`<div class="callout ok home-verdict" role="status">${ic('check')}<div><b>Passed</b><span class="small">${total === 1 ? 'The call answered as expected.' : `All ${total} calls answered as expected.`}</span></div></div>`;
    if (run.failed) return h`<div class="callout error home-verdict" role="status">${ic('x')}<div><b>Failed</b><span class="small">${parts}</span></div></div>`;
    return h`<div class="callout warn home-verdict" role="status">${ic('alert')}<div><b>${run.blocked ? 'Blocked' : 'Finished'}</b><span class="small">${parts || 'No test produced a result.'}</span></div></div>`;
  }

  function resultRow(r, meta) {
    const fix = r.fix || {};
    return h`<tr>
      <td style="width:96px">${badge(r.status)}</td>
      <td><div class="home-row">${method(r.method)}<b>${r.title}</b>${meta && meta.isNew ? h`<span class="tag">new</span>` : ''}${meta && meta.setup ? h`<span class="tag" title="Runs first because a later call needs a value it returns">setup</span>` : ''}</div>
        <div class="cell-sub mono small">${fmt.shortPath(r.endpoint)}</div>
        ${r.reason ? h`<div class="small mt-s ${r.status === 'failed' ? 'text-error' : 'text-warn'}">${r.reason}</div>` : ''}
        ${fix.action ? h`<div class="small muted">${fix.action}</div>` : ''}
        ${fix.href ? h`<div class="mt-s"><a class="btn xs primary" href="${fix.href}" data-link>${fix.label || 'Open Connections'}</a></div>` : ''}</td>
      <td style="width:70px">${r.statusCode ? C.statusCode(r.statusCode) : h`<span class="faint">–</span>`}</td>
      <td style="width:80px" class="small muted">${r.responseMs !== undefined && r.responseMs !== null ? fmt.ms(r.responseMs) : '–'}</td>
      <td style="width:90px">${r.id ? h`<button class="btn xs" data-result="${r.id}">Details</button>` : ''}</td>
    </tr>`;
  }

  QA.pages.home = {
    render(view) {
      const p = QA.state.project;
      QA.router.setCrumbs([{ label: 'Test an API' }]);
      if (!p) { view.innerHTML = String(C.projectRequired()); return null; }
      const mem = remembered[p.id] || (remembered[p.id] = { text: '' });
      let file = null;
      let timer = null;
      let alive = true;
      let busy = false;
      let shownIds = [];

      view.innerHTML = String(h`<div class="home">
        <div class="home-head"><h1>What do you want to test?</h1>
          <p>Type one sentence, a Jira key, or share a file. The test is created and run right here against <b>${p.name}</b> · ${p.environment}.</p></div>
        <form class="card home-box" data-form>
          <label class="sr-only" for="say">What to test</label>
          <textarea class="input home-input" id="say" name="say" rows="2" autocomplete="off" placeholder="Test the guest access token">${mem.text}</textarea>
          <div data-file></div>
          <div class="home-actions">
            <button type="button" class="btn" data-attach>${ic('upload')} Share a file</button>
            <input type="file" class="sr-only" data-file-input tabindex="-1" aria-label="Share a file" accept=".txt,.md,.json,.yaml,.yml,.csv,text/*,application/json">
            <span class="small muted">or drop it here</span>
            <span class="spacer"></span>
            <button type="submit" class="btn primary home-test" data-go>${ic('play')} Test</button>
          </div>
        </form>
        <p class="small muted home-hint">Say <button type="button" class="chip" data-ex="Test everything">Test everything</button>, name an API you already have, type a Jira key such as <span class="mono">${p.jiraProjectKey || 'PROJ'}-123</span>, or write the call as <span class="mono">GET /path</span>.
          A shared file can be a Postman collection, an OpenAPI document, a Postman environment, or notes that list calls as <span class="mono">METHOD /path</span>.</p>
        <div data-out aria-live="polite"></div>
      </div>`);

      const out = view.querySelector('[data-out]');
      on(out, 'click', '[data-xtab]', (e, b) => {
        const root = b.closest('[data-xv]');
        if (!root) return;
        const id = b.dataset.xtab;
        root.querySelectorAll('[data-xtab]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
        root.querySelectorAll('[data-xpane]').forEach((p) => p.classList.toggle('hidden', p.dataset.xpane !== id));
      });
      const input = view.querySelector('#say');
      const form = view.querySelector('[data-form]');
      const fileBox = view.querySelector('[data-file]');
      const fileInput = view.querySelector('[data-file-input]');
      const stop = () => { clearTimeout(timer); timer = null; };

      const drawFile = () => {
        fileBox.innerHTML = String(file ? h`<span class="chip on home-file">${ic('file')} ${file.name} · ${fmt.bytes(file.size)} <button type="button" class="home-file-x" data-clear-file aria-label="Remove ${file.name}">${ic('x')}</button></span>` : '');
      };
      const takeFile = async (f) => {
        if (!f) return;
        try { file = await readFile(f); drawFile(); input.focus(); } catch (e) { toastError(e, 'File not added'); }
      };

      const drawRun = (run, items, info, full) => {
        const tests = (info && info.tests) || [];
        const meta = Object.fromEntries(tests.map((t) => [t.id, t]));
        const seen = new Set(items.map((r) => r.testCaseId));
        const running = isRunning(run);
        const waiting = tests.filter((t) => !seen.has(t.id)).map((t) => ({ testCaseId: t.id, title: t.title, method: t.method, endpoint: t.endpoint, status: 'running' }));
        const every = [...items, ...(running ? waiting : [])];
        const total = run.total || every.length;
        shownIds = every.map((r) => r.testCaseId).filter(Boolean);
        // Long runs list what needs attention first; the full list stays one click away.
        const rows = every.length > MAX_ROWS ? [...every.filter((r) => r.status !== 'passed'), ...every.filter((r) => r.status === 'passed')].slice(0, MAX_ROWS) : every;
        out.innerHTML = String(h`${info && info.message ? h`<p class="home-said">${info.message}</p>` : ''}
          ${verdict(run, (run.passed || 0) + (run.failed || 0) + (run.blocked || 0) + (run.skipped || 0), total)}
          ${((info && info.notes) || []).map((n) => h`<p class="small muted">${n}</p>`)}
          <div class="card mt"><div class="table-wrap"><table class="t home-results"><thead><tr><th>Result</th><th>Call</th><th>HTTP</th><th>Time</th><th><span class="sr-only">Details</span></th></tr></thead>
            <tbody>${rows.map((r) => resultRow(r, meta[r.testCaseId]))}</tbody></table></div>
            <div class="home-row home-foot"><span class="small muted">${run.label || run.id} · ${fmt.ago(run.startedAt)}${rows.length < total ? ` · showing ${rows.length} of ${total}, failures first` : ''}</span><span class="spacer"></span>
              ${running ? '' : h`<button class="btn sm" data-again>${ic('refresh')} Run again</button>`}
              <a class="btn sm" href="/execution/${run.id}" data-link>Open full run</a></div>
            ${running || !shownIds.length ? '' : h`<div class="home-row home-downloads" data-downloads>
              <div class="small"><b>Download ${shownIds.length === 1 ? 'this test' : `these ${shownIds.length} tests`} as a script</b><div class="muted">Same calls and checks. Passwords and tokens stay out of the files.</div></div><span class="spacer"></span>
              <button class="btn sm" data-dl="postman" data-run="${run.id}">${ic('download')} Postman collection</button>
              <button class="btn sm" data-dl="playwright" data-run="${run.id}">${ic('download')} Playwright script</button>
              <button class="btn sm" data-dl="environment" title="Postman environment with the variables these scripts use. Secret values are left empty.">${ic('download')} Environment</button>
            </div>`}</div>
          ${running || !(full && full.length) ? '' : full.map((row) => {
            const view = C.exchangeView(row);
            return h`<div class="card mt"><div class="card-head"><h2>Response</h2><div class="row" style="gap:14px">${method(row.method)}<span class="small">${row.title}</span><span>${row.response && row.response.status !== undefined ? C.statusCode(row.response.status) : ''}</span></div></div><div class="card-body">${view.html}</div></div>`;
          })}`);
      };

      const DOWNLOADS = {
        postman: { url: (runId) => `/api/postman/collection${api.qs({ projectId: p.id, runId })}`, name: `${p.id}.postman_collection.json`, done: 'Import it in Postman together with the environment file.' },
        playwright: { url: (runId) => `/api/playwright/script${api.qs({ projectId: p.id, runId })}`, name: `${p.id}.api.spec.js`, done: 'Run it with: npx playwright test. The file header lists the values to set.' },
        environment: { url: () => `/api/postman/environment${api.qs({ projectId: p.id })}`, name: `${String(p.environment || 'environment').toLowerCase()}.postman_environment.json`, done: 'Fill the empty secret values before you run the scripts.' },
      };
      const download = async (el) => {
        const d = DOWNLOADS[el.dataset.dl];
        if (!d) return;
        el.classList.add('loading'); el.disabled = true;
        try {
          await api.download(d.url(el.dataset.run), d.name);
          toast(d.done, 'ok', 'File downloaded');
        } catch (e) { toastError(e, 'Download failed'); } finally { el.classList.remove('loading'); el.disabled = false; }
      };

      const watch = (runId, info) => {
        stop();
        mem.runId = runId;
        mem.info = info;
        const tick = async () => {
          if (!alive) return;
          try {
            const [run, res] = await Promise.all([
              api.get(`/api/runs/${encodeURIComponent(runId)}`),
              api.get(`/api/runs/${encodeURIComponent(runId)}/results${api.qs({ pageSize: 200, sort: 'seq', dir: 'ASC' })}`),
            ]);
            if (!alive || mem.runId !== runId) return;
            let full = [];
            if (!isRunning(run)) {
              const ids = (res.items || []).map((row) => row.id).filter(Boolean).slice(0, 8);
              const loaded = await Promise.all(ids.map((id) => api.get(`/api/results/${encodeURIComponent(id)}`).catch(() => null)));
              if (!alive || mem.runId !== runId) return;
              full = loaded.filter((row) => row && row.response);
            }
            drawRun(run, res.items || [], info, full);
            if (isRunning(run)) timer = setTimeout(tick, POLL_MS);
          } catch (e) {
            if (alive) out.innerHTML = String(errorBox(e));
          }
        };
        tick();
      };

      const show = (r) => {
        if (r.kind === 'run') { watch(r.runId, { message: r.message, notes: r.notes, tests: r.tests }); return; }
        mem.runId = null;
        const notes = (r.notes || []).map((n) => h`<div class="small mt-s">${n}</div>`);
        if (r.kind === 'info') {
          out.innerHTML = String(h`<div class="callout ok" role="status">${ic('check')}<div><b>${r.message}</b>${notes}
            ${r.href ? h`<div class="form-actions mt"><a class="btn primary" href="${r.href}" data-link>${r.actionLabel || 'Open'}</a></div>` : ''}</div></div>`);
          return;
        }
        const sug = r.suggestions || [];
        out.innerHTML = String(h`<div class="callout warn" role="status">${ic('alert')}<div><b>Nothing was run.</b> ${r.message}${notes}
          ${sug.length ? h`<div class="small mt">Closest stored endpoints:</div><div class="stack mt-s" style="gap:6px">${sug.map((t) => h`<div class="home-row"><button class="btn xs" data-run-ids="${t.id}">${ic('play')} Run</button>${method(t.method)}<span>${t.title}</span></div>`)}</div>` : ''}</div></div>`);
      };

      const send = async (payload) => {
        if (busy) return;
        busy = true;
        stop();
        const go = view.querySelector('[data-go]');
        go.classList.add('loading'); go.disabled = true;
        out.innerHTML = String(h`<div class="callout info home-verdict"><span class="spinner" aria-hidden="true"></span><div><b>Working…</b><span class="small">Reading what you shared and starting the run.</span></div></div>`);
        try {
          const r = await C.withProductionSafety((conf) => api.post('/api/agent/command', { action: 'test-this', projectId: p.id, ...payload, ...conf }));
          if (!alive) return;
          if (r) show(r);
          else out.innerHTML = String(h`<div class="callout warn" role="status">${ic('shield')}<div><b>Nothing was run.</b> Production writes were not confirmed.</div></div>`);
        } catch (e) {
          if (alive) out.innerHTML = String(errorBox(e));
        } finally {
          busy = false;
          go.classList.remove('loading'); go.disabled = false;
        }
      };

      const submit = () => {
        const text = input.value.trim();
        mem.text = text;
        if (!text && !file) { toast('Type what to test, add a Jira key, or share a file.', 'info'); input.focus(); return; }
        const payload = { text };
        if (file) payload.file = { name: file.name, content: file.content };
        file = null;
        drawFile();
        send(payload);
      };

      on(view, 'submit', '[data-form]', (e) => { e.preventDefault(); submit(); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
      input.addEventListener('input', () => { mem.text = input.value; });
      on(view, 'click', '[data-attach]', () => fileInput.click());
      fileInput.addEventListener('change', () => { takeFile(fileInput.files[0]); fileInput.value = ''; });
      on(view, 'click', '[data-clear-file]', () => { file = null; drawFile(); });
      on(view, 'click', '[data-ex]', (e, el) => { input.value = el.dataset.ex; submit(); });
      on(view, 'click', '[data-run-ids]', (e, el) => send({ testCaseIds: el.dataset.runIds.split(',') }));
      on(view, 'click', '[data-again]', () => { if (shownIds.length) send({ testCaseIds: shownIds }); });
      on(view, 'click', '[data-result]', (e, el) => C.openResult(el.dataset.result));
      on(view, 'click', '[data-dl]', (e, el) => download(el));
      form.addEventListener('dragover', (e) => { e.preventDefault(); form.classList.add('drag'); });
      form.addEventListener('dragleave', (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove('drag'); });
      form.addEventListener('drop', (e) => { e.preventDefault(); form.classList.remove('drag'); takeFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });

      // Latest result: the run started from this screen, otherwise the project's most recent run.
      if (mem.runId) watch(mem.runId, mem.info);
      else {
        api.get(`/api/runs${api.qs({ projectId: p.id, pageSize: 1 })}`).then((d) => {
          const last = d && d.items && d.items[0];
          if (!alive || busy || mem.runId) return;
          if (last) watch(last.id, { message: 'Latest result' });
          else out.innerHTML = String(h`<p class="small muted home-said">${p.name} has no runs yet. Your first result appears here.</p>`);
        }).catch(() => { /* the box still works without the latest result */ });
      }
      setTimeout(() => { if (alive) input.focus(); }, 30);
      return () => { alive = false; stop(); };
    },
  };
})();
