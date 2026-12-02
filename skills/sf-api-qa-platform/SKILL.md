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

## Install (Claude)

Copy this folder into Claude skills:

- Project: `<repo>/.claude/skills/sf-api-qa-platform/`
- Personal: `~/.claude/skills/sf-api-qa-platform/`

Register the MCP server from `mcp/README.md` / `mcp/mcp.json.example` in Claude Desktop or Claude Code settings. Start the platform with `npm start` before using tools.

## Prerequisites

1. Platform running: `npm start` (or `npm run dev`).
2. MCP server: `node mcp/server.js` via host MCP config.
3. Optional default project: env `QA_PROJECT_ID=PRJ-…`.

## When to use MCP vs skill alone

| Situation | Prefer |
| --- | --- |
| MCP `sf-api-qa-platform` listed | Call MCP tools (`health`, `list_projects`, …) |
| MCP down / not configured | HTTP to `/api/*` as in `docs/API.md` |
| User asks to install MCP/skill | Follow `mcp/README.md` |

## Operator sequence

1. `health` → `list_projects` → pick `projectId`.
2. `test_connection` if org/Jira/SFCC looks stale. Never invent secrets; only confirm prefixes exist in `.env`.
3. Stories: `sync_stories` / `get_story`. Docs: `add_context_doc` (body or **local** `filePath` only).
4. Generate: `generate_tests` (`inputSource`: `jira` | `docs` | `jira+docs`). Stop for human review.
5. Story suites: `approve_proposal` **only** with `confirmed=true` after the user explicitly asks to approve. Never auto-approve.
6. Postman: `import_postman` → tests are **ready** (no approve).
7. Run: `start_run` → poll `get_run` / `get_run_results`. Optional `postResultToJira` is a pass/fail comment, not a defect.
8. Failures: `get_run_analysis` → `preview_defect` → show draft → `create_defect` with `confirmed=true` **only** if the user asked to create the Jira bug.
9. Regressions: `compare_runs`, `quality_gate`. Report: `get_report`.
10. Ad hoc: `test_this` / `agent_command` / `try_api` (production writes need confirm flags).

## Labels

- **VERIFIED** — live describe/org
- **ASSUMED** — heuristics, import, CLI, demo
- **RECOMMENDED** — AI extras

## Guardrails (non-negotiable)

- No secrets in tool args, chat, or Jira descriptions (platform masks; still do not paste tokens).
- No auto-approve of story proposals; no auto-create of Jira defects.
- Production writes: `confirmProductionWrites`; DELETE: also `confirmDelete`.
- Do not edit Postman-gap lab files unless the user asked for those features.
- Pass/fail comes from the runner after approve/run — not from the model.

## Related

- MCP install and tool catalog: `mcp/README.md`, `mcp/tools.js`.
- REST reference: `docs/API.md`.
- Cursor project copy: `.cursor/skills/sf-api-qa-platform/`.
