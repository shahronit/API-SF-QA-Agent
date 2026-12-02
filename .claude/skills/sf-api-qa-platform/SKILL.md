---
name: sf-api-qa-platform
description: >-
  Drive the Salesforce API QA Platform via its MCP tools or REST API — projects,
  Jira stories, context docs, generate/approve suites, Postman import, runs,
  reports, defect preview/create, Test an API, Try an API. Use when the user
  mentions this QA platform, SF API repo, MCP sf-api-qa-platform, generating or
  running API tests, Postman imports, SLAS/SFCC runs, or filing Jira defects from failures.
---

# Salesforce API QA Platform

Operate **this application** (repo root). Prefer the **`sf-api-qa-platform` MCP** tools when connected; otherwise call `http://127.0.0.1:$PORT` (default **4317**). Do not invent a parallel Postman-only world as source of truth.

## Prerequisites

1. Platform running: `npm start` (or `npm run dev`).
2. MCP server: `node mcp/server.js` via Claude Desktop / Claude Code MCP config (`mcp/README.md`).
3. Optional default project: env `QA_PROJECT_ID=PRJ-…`.

## Operator sequence

1. `health` → `list_projects` → pick `projectId`.
2. `test_connection` if org/Jira/SFCC looks stale. Never invent secrets.
3. Stories: `sync_stories` / `get_story`. Docs: `add_context_doc` (body or **local** `filePath` only).
4. Generate: `generate_tests`. Stop for human review.
5. `approve_proposal` only with `confirmed=true` after explicit user approve. Never auto-approve.
6. Postman: `import_postman` → ready tests (no approve).
7. `start_run` → `get_run` / `get_run_results`.
8. Failures: `preview_defect` → `create_defect` with `confirmed=true` only if user asked to file the bug.
9. `compare_runs`, `quality_gate`, `get_report`. Ad hoc: `test_this` / `try_api`.

## Guardrails

- No invented secrets; no auto-approve; no auto-create Jira defects.
- Production writes need `confirmProductionWrites`; DELETE needs `confirmDelete`.
- Pass/fail from the runner — not the model.

## Related

- Portable copy: `skills/sf-api-qa-platform/`
- MCP: `mcp/README.md`
