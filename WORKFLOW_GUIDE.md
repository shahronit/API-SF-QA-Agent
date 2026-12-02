# API Testing Workflow Guide

## Main path

```
Connect → Create tests → Run → Report
```

Day-to-day you mostly use two screens:

1. **Test an API** — type a sentence, Jira key, or share a file; tests are saved and can run immediately.
2. **Connections** — org, Jira, HTTP/Postman, environment variables, runners.

## Navigation

### Primary

| Page | Purpose |
| --- | --- |
| **Test an API** | One sentence, Jira key, or file → create/run tests |
| **Connections** | Salesforce / SFCC, Jira, Postman / HTTP, CLI generators, environment file |

### Advanced

| Page | Purpose |
| --- | --- |
| **Dashboard** | Quality KPIs and recent runs |
| **Jira tickets** | Sync stories, generate proposals, review classification |
| **Tests** | Browse, edit, reorder (Edit sequence), run selected, export |
| **Run tests** | Start runs, live activity, results, failure analysis |
| **Defects** | Defects linked from failed results |
| **Reports** | Download PDF / Excel / CSV / HTML for a run |
| **Try an API** | Manual request (same connectors as the runner) |
| **HTTP / Postman** | Collections, import, Newman / Playwright downloads |
| **Traceability** | Story → test → execution → defect |
| **Ask the assistant** | Natural-language commands and ad hoc scenarios |
| **Audit log** | Who did what |
| **Projects** / **New project** | Multi-project workspace |
| **How QA works** | Four-stage checklist for the current project |

## Quick start

1. Open **Connections** (or **New project**) and set Salesforce or Commerce Cloud, optional Jira, and import a Postman environment if you have one.
2. On **Test an API**, import a collection or type e.g. `Test everything` / `GET /services/data/v62.0/limits`.
3. Open **Run tests** (or let Test an API start a run) and watch live activity.
4. On a **failed** result: **Preview Jira defect** → review → **Create Jira defect** (only with confirm; Jira must be configured).

## Creating tests

### Import Postman (fastest)

- Share a collection on **Test an API**, or use **HTTP / Postman**.
- Imported requests become **ready** test cases — no generate/approve step.
- Import the matching environment on Connections so `{{siteId}}`, SLAS clients, etc. resolve during runs.

### Generate from Jira

1. **Jira tickets** → Sync (or sync-and-generate).
2. Generate for a story (optional integration docs on the project).
3. Review the proposal → **Approve** (never auto-approved).
4. Optionally post a coverage comment to Jira (`postToJira`).

### One-off scenario

- **Test an API** or **Ask the assistant**: e.g. `Test creating a Contact without a LastName`.
- Saved as ready ASSUMED tests; production writes still need confirmation.

## Running tests

1. **Run tests** → Start a run (or Run selected on **Tests**).
2. Choose executor: **platform** (default), Postman MCP, or Playwright MCP.
3. Empty filters run every ready test in **test case number order** (`TC-00005` before `TC-00012`). A saved sequence from **Tests → Edit sequence** overrides that.
4. Upstream tests that produce required `{{variables}}` are included when dependency resolution is on.
5. Optional: post a pass/fail **comment** on the Jira story after the run — that is not a defect.

## Defects from failures

1. Open the run → Results or Failure analysis.
2. On a **failed** row (not blocked): **Preview Jira defect**.
3. Review the masked draft; click **Create Jira defect** (`confirmed: true`).
4. The defect key is stored on the result and can link to the story.

Blocked results usually need configuration (missing secret, env var, connection) — fix and re-run rather than filing a defect.

## Key concepts

### Provenance labels

- **VERIFIED** — live org describe / live check  
- **ASSUMED** — import, heuristics, demo, CLI, chat  
- **RECOMMENDED** — AI extras  

### Environments and SFCC

- Active Postman environment under Connections fills `{{var}}` during runs and Try an API.
- Commerce site names like `PCL` stay as `{{siteId}}`; aliases cover `HOST`/`host`, `short_code`/`shortCode`, `version_2`, `pcl-client-id-sandbox`, `api-gw-host`.
- Private-client SLAS guest tokens need a real client id **and secret** (`private_client_*` or `SFCC_<PREFIX>_CLIENT_*`). Description text from Postman is ignored.

### Production safety

- Confirm writes; confirm DELETE again; no automatic cleanup in Production.
- Secrets are masked in UI, reports, and defect drafts.

### Ticket classification

- Stories get an advisory **needs API testing?** badge (ASSUMED). It never blocks Generate; the assistant can offer “Analyze anyway”.

## Common tasks

| Task | Where |
| --- | --- |
| Import collection / env | Test an API or HTTP / Postman + Connections |
| Generate from story | Jira tickets → Generate → Approve |
| Reorder suite | Tests → Edit sequence |
| Run P0/P1 only | Run dialog filters |
| Manual call | Try an API |
| Raise defect | Run result → Preview → Create |
| CI export | HTTP / Postman or `api-tests/` scripts |
| Compare runs / gate | `/api/runs/:id/compare`, `/api/runs/:id/gate` |

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Salesforce MCP unavailable banner | Design still works; connect org OAuth/CLI for live validation |
| `{{siteId}}` / `{{HOST}}` blocked | Ensure environment is active; aliases fill from Connections — re-run after setting vars |
| SLAS private client secret missing | Set real `private_client_secret` or `SFCC_<PREFIX>_CLIENT_SECRET`, restart |
| Production read-only | Expected — confirm writes or use a non-prod project |
| Defect create disabled | Configure Jira URL, project key, and `JIRA_EMAIL` / `JIRA_API_TOKEN` |

## Keyboard shortcuts

- **⌘K** or **/** — Command palette  
- **Escape** — Close modals  
- **Enter** — Confirm dialogs  
