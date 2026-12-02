# UI structure (current)

The product UI prioritises two everyday actions. Historical “sidebar regrouping” notes below are superseded by this layout.

## Primary navigation

| Route | Label | Role |
| --- | --- | --- |
| `/` | **Test an API** | Sentence, Jira key, or file → create and optionally run tests |
| `/projects/:id?tab=connection` | **Connections** | Org, Jira, HTTP/Postman, SFCC, environment file, CLI logins |

## Advanced navigation

Pinned open while you are on an Advanced page (or when you expand Advanced):

| Route | Label |
| --- | --- |
| `/dashboard` | Dashboard |
| `/stories` | Jira tickets |
| `/testcases` | Tests (includes Edit sequence) |
| `/execution` | Run tests |
| `/defects` | Defects |
| `/reports` | Reports |
| `/explorer` | Try an API |
| `/automation` | HTTP / Postman |
| `/traceability` | Traceability |
| `/agent` | Ask the assistant |
| `/logs` | Audit log |
| `/projects` | All projects |
| `/projects/new` | New project |
| `/workflow` | How QA works (Connect → Create → Run → Report) |

## Key UX behaviours

- **Imported Postman tests** appear on Tests as ready — no approve step.  
- **Story-generated suites** still require proposal review and approve.  
- **Run order** defaults to test case number; custom order via Tests → Edit sequence (`POST /api/testcases/reorder`).  
- **Failed results** offer Preview Jira defect → Create (explicit confirm). Blocked results point at configuration.  
- **Connections → Environment** shows Set / Empty / Description text for Postman vars; private values are hidden.  
- **Live activity** on a run streams pass / fail / blocked / skipped over SSE.  
- Theme toggle and ⌘K / `/` command palette remain global.

## Implementation anchors

- Nav: `public/js/app.js` (`mainItems`, `ADVANCED`)  
- Home / Test an API: `public/js/pages/home.js` + `server/routes/simple-test.js`  
- Run UI: `public/js/pages/execution.js`  
- Defect preview: `public/js/core/components.js` (`defectPreview`)  
- Try an API / lab: `public/js/pages/explorer.js`, `http-client.js`, `server/routes/http-lab.js`  
