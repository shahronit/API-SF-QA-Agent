# Salesforce API QA Platform

Enterprise QA automation for Salesforce and Commerce Cloud APIs. Import a Postman collection or generate suites from a Jira story (plus optional integration docs), review proposals when required, run tests with live status, validate Salesforce data, preview Jira defects (never auto-created), and export reports plus Postman/Playwright assets.

It runs on **Node.js 22.5+ with zero runtime dependencies** — no `npm install` in the repo root.

## Quick start

```bash
cp .env.example .env        # optional for demo; required for real orgs / SFCC / Jira
npm start                   # http://127.0.0.1:4317 (or PORT from .env)
```

The workspace starts empty. Create a project from **New project** / **Connections**, or load sample data with `npm run seed`. Set `SEED_DEMO=true` only if you want sample projects loaded automatically when the database has none.

| Command | Purpose |
| --- | --- |
| `npm start` | Start the platform |
| `npm run dev` | Start with auto-reload |
| `npm run seed` | Reset the database and re-seed demo data |
| `npm test` | Unit and API tests (`node:test`) |
| `npm run test:ui` | Headless UI smoke of pages and key interactions |
| `npm run snapshot` | Read-only HTML snapshots in `docs/snapshots/` |
| `npm run mcp` | Start the stdio MCP server (platform must already be running) |

## MCP + Agent Skill (Cursor / Claude)

Expose the whole platform to Cursor or Claude as MCP tools, with an installable skill that teaches the approve → run → defect workflow.

**Cursor (step-by-step):** see [Add MCP + Skill to your Cursor account](mcp/README.md#step-by-step-add-mcp--skill-to-your-cursor-account) in [`mcp/README.md`](mcp/README.md) — project vs global `mcp.json`, Customize → MCPs, and personal `~/.cursor/skills/`.

Quick path:

1. `npm start` (match `QA_PLATFORM_URL` to `PORT`).
2. MCP: use repo `.cursor/mcp.json`, or merge into `%USERPROFILE%\.cursor\mcp.json` for all projects ([`mcp.json.example`](mcp/mcp.json.example)).
3. Skill: repo `.cursor/skills/sf-api-qa-platform/`, or copy `skills/sf-api-qa-platform/` → `~/.cursor/skills/` (account-wide). Claude: `.claude/skills/` or `~/.claude/skills/`.

Guardrails match the app: no invented secrets; story suites need human `approve_proposal` with `confirmed=true`; Jira defects need `preview_defect` then `create_defect` with `confirmed=true`.

## Everyday UI

Primary navigation is intentionally short:

1. **Test an API** (`/`) — one sentence, a Jira key, or a shared file (Postman collection/environment, OpenAPI, or written `METHOD /path`). Creates ready tests and can run them immediately.
2. **Connections** — Salesforce / SFCC, Jira, Postman / HTTP, Playwright MCP, Cursor/Gemini CLI login, and the active **environment file** (Postman variables). Secrets stay in `.env`.

Everything else lives under **Advanced**: Dashboard, Jira tickets, Tests, Run tests, Defects, Reports, Try an API, HTTP / Postman, Traceability, Ask the assistant, Audit log, Projects, How QA works.

## Connecting Salesforce, SFCC, Jira, and runners

Credentials never go into the UI database, logs, reports, or Jira. Each project stores a **credential prefix**; the server reads secrets from environment variables:

```bash
SF_ACME_QA_AUTH_FLOW=client_credentials      # or jwt | refresh_token
SF_ACME_QA_LOGIN_URL=https://acme--qa.sandbox.my.salesforce.com
SF_ACME_QA_CLIENT_ID=…
SF_ACME_QA_CLIENT_SECRET=…
# Commerce Cloud SLAS / OCAPI (prefix from Connections → Commerce Cloud)
SFCC_GW_CLIENT_ID=…
SFCC_GW_CLIENT_SECRET=…          # required for private-client guest tokens
JIRA_EMAIL=…            JIRA_API_TOKEN=…
HTTP_GW_BASE_URL=…      # optional BFF / API gateway base URL
```

On **Connections**:

1. **Salesforce** — instance URL, API version, credential prefix; optional MCP or CLI for live describe/SOQL. Prefer **Log in** (`sf org login web`) when available.
2. **Commerce Cloud** — host / short code, site id, realm (`organization_id`). Private-client SLAS needs `SFCC_<PREFIX>_CLIENT_ID` **and** `_CLIENT_SECRET` (Postman description text is not a secret).
3. **Jira** — site URL and project key. Sync tickets and generate suites for review; nothing posts to Jira unless you opt in.
4. **Postman / HTTP** — import collections and environment files; set HTTP base URL / bearer when testing BFFs. Collections become **ready tests immediately** (no generate/approve for imports).
5. **Playwright MCP** / **Postman MCP** — optional executors when you start a run; otherwise the **platform runner** is used.
6. **Cursor / Gemini CLI** — optional script generators from story + context docs. Login via CLI session only — the app rejects Cursor/Gemini API keys.

When Salesforce MCP is unavailable, design and automation still work; live Salesforce validation is disabled until the org is connected.

## How the workflow fits together

1. **Connect** — project, org, Jira, HTTP/Postman, environment variables.
2. **Create tests** — import Postman (ready immediately), or generate from a Jira story / integration docs → **human approve** for story suites. Labels: **VERIFIED** (live describe), **ASSUMED** (heuristics/import/CLI), **RECOMMENDED** (AI extras).
3. **Run** — platform / Postman MCP / Playwright MCP. Default order is test case number (`TC-00005` before `TC-00012`) unless you save a custom sequence on Tests. Upstream producers of `{{vars}}` are pulled in when dependencies are enabled. Live activity streams over SSE.
4. **Report** — assertions, Salesforce field validation, failure analysis, PDF/Excel/CSV/HTML reports. Defects: **Preview Jira defect** → review masked draft → **Create Jira defect** (explicit confirm only). Optional pass/fail comment on a story is not a defect.

**Ask the assistant** and **Test an API** also accept one-line scenarios (`Test creating a Contact without a LastName`); those are saved as ready ASSUMED cases (e.g. tagged `simple-test` / `chat-generated`) under the same safety and masking rules.

## Safety model

Production projects are read-only by default. Writes require typed confirmation; DELETE needs a second confirmation. Generated Production suites are read-only smoke. Test data cleanup never runs in Production. Mutating API calls must be JSON (CSRF guard). Responses are masked (tokens, secrets, session IDs, JWTs). Provenance labels keep assumptions from looking like live-org facts.

The server binds to `127.0.0.1` by default. Share it behind an authenticating reverse proxy rather than exposing the port.

## Project layout

```
server/            HTTP server, routes, engines, connectors (no npm deps)
  connectors/      Salesforce, Commerce Cloud, Jira, HTTP, Postman/Playwright MCP, demo simulators
  engine/          generator, runner, assertions, validator, analyzer, defects, environments,
                   collection import, SLAS/auth apply, reports, safety, CLI generators
  lib/             masking, errors, templating, schema, ZIP/XLSX/PDF
  routes/          REST API (see docs/API.md)
mcp/               Stdio MCP server (tools → platform REST); install notes for Cursor/Claude
skills/            Portable Agent Skill (copy to Cursor/Claude skills folders)
public/            Vanilla JS SPA (Test an API, Connections, Advanced pages)
api-tests/         CI assets: collections, environments, Newman / platform suite scripts
scripts/           Snapshot builder and UI smoke
.github/workflows/ GitHub Actions
docs/              API reference and UI snapshots
```

## Supported APIs

Salesforce REST, SOAP, Bulk / Bulk 2.0, Composite / Graph / Collections, GraphQL, Tooling, Metadata, Connect, Apex REST, Platform Events / CDC guidance, OAuth; **Salesforce B2C Commerce Cloud** (OCAPI, SCAPI, SLAS); and custom HTTP / BFF APIs via Connections and Try an API.

Assertion types include `status`, `jsonpath`, `header`, `responseTime`, `sfError`, `schema`, `bodyContains`, and `csv`. Tests tagged `poll` retry on live orgs until assertions pass.

## Notes

- Default listen port is **4317** (`.env.example`); override with `PORT=` (this workspace often uses `4318`).
- Newman is optional and lives under `api-tests/package.json`.
- Demo simulator behaviour is labelled **ASSUMED** until re-run against a live org.
- Repo: [shahronit/API-SF-QA-Agent](https://github.com/shahronit/API-SF-QA-Agent).
