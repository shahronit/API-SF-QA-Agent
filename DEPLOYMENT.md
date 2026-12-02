# Deployment Guide

## Repository

- **GitHub:** https://github.com/shahronit/API-SF-QA-Agent.git  
- **Branch:** `master`  
- **Runtime:** Node.js **22.5+**, zero root `npm` dependencies  

```bash
git clone https://github.com/shahronit/API-SF-QA-Agent.git
cd API-SF-QA-Agent
cp .env.example .env    # set PORT, SF_*, SFCC_*, JIRA_*, HTTP_* as needed
npm start               # http://127.0.0.1:$PORT (default 4317)
```

Optional demo data: `npm run seed`, or `SEED_DEMO=true` when the DB has no projects.

## What ships in the repo

```
server/              Zero-dep Node backend (routes, engines, connectors)
public/              Vanilla JS SPA
api-tests/           Newman / platform CI scripts (Newman deps optional under api-tests/)
docs/                API.md, snapshots/
.github/workflows/   CI (platform tests, sync-and-generate generate-only)
.env.example         Credential templates (never commit .env)
README.md            Quick start
WORKFLOW_GUIDE.md    Operator workflow
```

## Features checklist (current)

### Backend

- Salesforce org OAuth / CLI login, MCP optional for describe/SOQL  
- Commerce Cloud OCAPI / SCAPI / SLAS (private Basic + public client paths)  
- Postman collection import → ready tests; environment files under Connections  
- Jira sync, generate (engine / Cursor CLI / Gemini CLI), human approve  
- Context docs (paste or local path) for doc-driven generation  
- Platform runner with SSE live activity, dependency resolution, custom run order  
- Salesforce data validation, contract checks, cleanup (non-prod)  
- Defect preview → confirmed create; never auto-file  
- Reports: JSON, CSV, HTML, XLSX, PDF  
- HTTP lab: environments, cookies, history, curl, GraphQL, WS, gRPC helpers, mocks  
- Run compare, flaky list, CI quality gate  

### Frontend

- **Test an API** + **Connections** as primary nav; Advanced for the rest  
- Live run ribbon / activity log  
- Try an API, defect preview modal, production safety dialogs  
- Light / dark theme, command palette (⌘K)  

### Quality

- `npm test` — `server/tests/*.test.js` (node:test)  
- `npm run test:ui` — headless UI smoke  
- Secret masking and production confirmations covered in tests  

## Deploy notes

1. Bind to `127.0.0.1` unless behind SSO reverse proxy; set `HOST` / `PORT` in the environment.  
2. Persist `DATA_DIR` (SQLite). Ephemeral disks lose projects/runs on restart.  
3. Inject secrets via env / secret manager — never into project JSON.  
4. Loopback-only: Connections can write `.env` for local prefixes.  
5. For Render / containers: bind `0.0.0.0:$PORT` only if your host requires it and auth is in front of the app.

## CI

- Platform unit/API tests: `npm test`  
- Optional: `api-tests/scripts/run-suite.js` against a running platform (`QA_PLATFORM_URL`)  
- `sync-and-generate` workflows are **generate-only** (`approve` is a no-op)  

## Security

Never commit Salesforce/Jira/SFCC tokens. Masking (`server/lib/mask.js`) redacts secrets in responses, reports, and defect drafts. Defect creation requires `confirmed: true`.

## Docs map

| File | Content |
| --- | --- |
| README.md | Quick start and product overview |
| WORKFLOW_GUIDE.md | How to operate the UI |
| docs/API.md | REST API reference |
| api-tests/README.md | CI / Newman assets |
| UI_IMPROVEMENTS.md | Current UI structure notes |

**Node.js required:** 22.5 or later.
