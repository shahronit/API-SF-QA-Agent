# REST API reference

Base URL `http://127.0.0.1:4317` (or `http://127.0.0.1:$PORT` from `.env`). All responses are JSON and pass through the masking layer. Requests that change state must send `Content-Type: application/json` (CSRF guard). Errors always have the shape:

```json
{ "error": "What happened", "status": 409, "cause": "Possible cause", "evidence": ["…"], "action": "Recommended action", "code": "OPTIONAL_CODE" }
```

List endpoints accept `page`, `pageSize` (≤ 200), `sort`, `dir` (`ASC|DESC`) and `q`, and return `{ items, page, pageSize, total, pages }`. Most project-scoped endpoints take `projectId` as a query parameter. The audit identity comes from `X-Forwarded-User` (falls back to `APP_USER`).

## Platform and projects

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Liveness and version |
| GET | `/api/meta` | Environments, API types, test types, priorities, agent modes, workflow steps, current user |
| GET | `/api/projects/:id/workflow` | Persisted QA lifecycle (4 stages: Connect, Create tests, Run, Report) |
| PUT | `/api/projects/:id/workflow` | Restore/visit a stage `{ currentStep }`. Legacy 13-step ids still resolve. |
| GET | `/api/projects/:id/jira/options` | Epics, sprints, issue types and stories for requirement picking |
| GET | `/api/projects/:id/postman/collections` | Discover existing Postman collections (MCP, local files, generated) |
| POST | `/api/projects/:id/postman/analyze` | Compare workspace collections with required coverage (reuse before create) |
| POST | `/api/projects/:id/postman/proposals` | Queue a collection update for approval |
| POST | `/api/projects/:id/postman/proposals/:pid/approve` | Apply collection changes only after review |
| POST | `/api/projects/:id/postman/create` | Create a new collection when none is suitable |
| GET | `/api/projects` | Projects with stats and connection status (`includeArchived=true`) |
| POST | `/api/projects` | Create. Rejects secret-looking fields; credentials are referenced by `credentialRef` prefix |
| GET/PUT/DELETE | `/api/projects/:id` | Read, update, archive |
| GET | `/api/projects/:id/connection` | Connection config plus which credential variables are set (booleans only). Includes Salesforce MCP URL/command presence, Jira, Commerce Cloud, and `loopback` |
| PUT | `/api/projects/:id/connection` | Save non-secret connection config: Salesforce org (`instanceUrl`, `apiVersion`, `mode`, `credentialRef`), MCP (`salesforceMcp.url` / `command`), Jira site/project/JQL, Commerce Cloud (`enabled`, host, site/org/shortCode) |
| POST | `/api/projects/:id/connection/secrets` | Loopback-only: write Salesforce / Jira / Commerce Cloud secrets into local `.env` (never stored in the database or returned to the browser) |
| POST | `/api/projects/:id/connection/test` | Test Salesforce org or MCP, Jira (`/myself`), and Commerce Cloud (OCAPI/SCAPI product search when enabled) |
| GET | `/api/projects/:id/sobjects` | Describe global (labelled VERIFIED or ASSUMED) |
| GET | `/api/projects/:id/sobjects/:name` | Describe one object (10-minute cache, `refresh=true`) |
| POST | `/api/projects/:id/soql` | Read-only single `SELECT` |
| GET | `/api/search?q=` | Global search: stories, tests, runs, endpoints, defects, saved requests, objects |
| GET | `/api/audit` | Audit log (`category`, `q`) |

## Stories, generation and traceability

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/stories` | Stories with coverage (`sprint`, `status`, `q`). Each story includes a `classification` (`needsApiTesting`, `confidence`, `reasons`, label `ASSUMED`) — a heuristic, advisory read on whether the ticket plausibly needs API testing at all |
| POST | `/api/stories/sync` | Pull stories from Jira (`{ jql? }`). Read-only for Jira |
| POST | `/api/stories/sync-and-generate` | Sync from Jira then propose API test scripts for tickets that need coverage (`{ jql?, onlyNeedingApi? }`). Returns `{ synced, selected, skipped, proposals, errors }` — nothing is approved until review |
| POST | `/api/stories` | Add a story manually |
| GET | `/api/stories/:key` | Story with scenarios, tests, defects, proposals (`refresh=true` re-reads Jira) |
| POST | `/api/generate` | `{ storyKey?, inputSource?: "jira"\|"docs"\|"jira+docs", docIds? }` → proposal with analysis (`classification`, `generator`, `inputSource`, `traceability`). Story suites are not saved as tests until approve |
| POST | `/api/stories/plan-from-docs` | Propose tests from context docs (optional `storyKey`) |
| POST | `/api/stories/:key/link-tests` | Attach existing test cases to a story |
| DELETE | `/api/stories/:key/tests` | Remove tests linked to a story (`projectId` required) |
| GET | `/api/proposals`, `/api/proposals/:id` | Proposal history / detail |
| POST | `/api/proposals/:id/approve` | `{ selected?: {scenarioIndex: [testIndex]}, postToJira?: boolean }`. Jira is changed only when `postToJira` is true |
| POST | `/api/proposals/:id/reject` | Reject a proposal |
| GET | `/api/traceability` | Metrics and the story → scenario → test → execution → defect tree |
| POST | `/api/regression/impact` | `{ storyKey?, objects?, endpoints? }` → ranked impacted tests (RECOMMENDED) |

## Scenarios and test cases

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/scenarios` | Filter by `type`, `priority`, `storyKey`, `apiType`, `status` |
| PUT/DELETE | `/api/scenarios/:id` | Update priority/status/title, or delete with its tests |
| GET | `/api/testcases` | Filter by `priority`, `testType`, `apiType`, `status`, `label`, `lastResult`, `storyKey`, `scenarioId`, `method`, `tag`, `from`, `to` |
| POST | `/api/testcases` | Create. Priority is calculated when omitted. `Authorization` headers are rejected |
| GET/PUT/DELETE | `/api/testcases/:id` | Read (with history and defects), update, delete. Setting `label: VERIFIED` requires `confirmVerified: true` |
| POST | `/api/testcases/:id/duplicate` | Copy a test case |
| POST | `/api/testcases/bulk` | `{ ids, priority?, status?, testType?, delete? }` |
| POST | `/api/testcases/reorder` | `{ ids: string[] }` — persist custom run order (`sequenceCustom` on the project) |
| POST | `/api/testcases/:id/automate` | Postman item and Newman / Node commands for one test |
| GET | `/api/insights` | Endpoints above a failure-rate threshold (`failureRate`), duplicates, coverage gaps |

## Execution

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/runs` | Start a run: `{ testCaseIds?, filter?: {priority, testType, storyKey, apiType, lastResult, tag}, mode?: "failed", fromRunId?, resolveDependencies?, label?, trigger?, executor?: "playwright"\|"postman"\|"platform"\|"auto", postResultToJira?, confirmProductionWrites?, confirmDelete?, skipWrites? }`. Default order is test case number unless the project has a saved custom sequence. In Production, returns `409 PRODUCTION_CONFIRMATION_REQUIRED` / `PRODUCTION_DELETE_CONFIRMATION_REQUIRED` until confirmed, or use `skipWrites` for read-only |
| GET | `/api/runs` | Run history (`status`, `environment`, `from`, `to`, `q`) |
| GET | `/api/runs/:id` | Run with counts, summary, created records, Jira activity, `active` |
| GET | `/api/runs/:id/results` | Results (`status`, `priority`, `testType`, `q`) |
| GET | `/api/runs/:id/stream` | Server-sent events: `snapshot`, `run-start`, `test-start`, `test-result`, `notice`, `stopping`, `cleanup-start`, `run-end` |
| POST | `/api/runs/:id/stop` | Stop after the current test |
| GET | `/api/runs/:id/analysis` | Failure categories, defect candidates, hotspots, regression recommendation, AI summary |
| GET | `/api/runs/:id/compare` | Diff against `baseline` (run id, default `previous` = last finished run sharing tests): `newlyFailing`, `fixed`, `stillFailing`, `newTests`, `notRerun`, `slower` (≥50% and ≥200 ms), `flaky`, `verdict` |
| GET | `/api/runs/:id/gate` | CI quality gate: `minPassRate` (default 100), `requireP0` (default true), `maxBlocked`, `maxNewFailures`, `baseline` → `{ passed, passRate, checks[] }` |
| GET | `/api/flaky` | Tests that flipped pass↔fail at least twice across the last `window` (default 5) runs |
| GET | `/api/results/:id` | Full request, response, assertions, Salesforce validation, contract check, analysis |
| POST | `/api/explorer/execute` | Ad-hoc request `{ method, path, headers, query, body, variables, auth, apiType }` with the same production safety |
| POST | `/api/explorer/generate-test` | Draft a test case from an explorer exchange |
| GET | `/api/explorer/templates` | Request templates for every supported API type |

## Defects (Jira)

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/defects/preview` | `{ resultId }` → masked draft, existing-defect check, Jira availability. Never creates anything |
| POST | `/api/defects` | Create after review. Requires `confirmed: true`; links to the story unless `linkToStory: false` |
| GET | `/api/defects`, `/api/defects/:id` | List (`status`, `severity`, `storyKey`, `q`) / detail |
| PUT | `/api/defects/:id` | Update locally; `pushToJira: true` also requires `confirmed: true` |
| POST | `/api/defects/:id/sync` | Refresh status from Jira |

## Test data, contracts, saved requests

| Method | Path | Description |
| --- | --- | --- |
| GET/POST | `/api/testdata` | List (`category`, `object`, `storyKey`) / create |
| PUT/DELETE | `/api/testdata/:id` | Update / delete |
| POST | `/api/testdata/generate` | `{ object, category, count, storyKey? }` from the object describe |
| POST | `/api/testdata/import` | `{ format: csv|json, content, category, object? }` |
| POST | `/api/testdata/cleanup` | Preview tracked records; delete with `confirmed: true`. Disabled in Production |
| GET/POST | `/api/contracts` | List / upload OpenAPI 3, Swagger 2 (JSON or YAML) or JSON Schema |
| GET/DELETE | `/api/contracts/:id` | Operations and spec / delete |
| POST | `/api/contracts/:id/validate` | Validate a run's results (`runId`, default latest) |
| POST | `/api/contracts/:id/check` | Validate one sample response |
| GET/POST/DELETE | `/api/requests[/:id]` | Saved explorer requests |

## Reports, automation and agent

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/dashboard` | KPIs, trends, ribbon. Filters: `projectId`, `environment`, `apiType`, `testType`, `priority`, `status`, `sfOrg`, `jiraProjectKey`, `sprint`, `from`, `to` |
| GET | `/api/reports/:runId?format=json|csv|html|xlsx|pdf` | Execution report |
| GET | `/api/postman/collection` | Postman v2.1 collection (`priority`, `testType`, `ids`) |
| GET | `/api/playwright/script` | Playwright script download for selected tests |
| GET | `/api/exports/summary` | What will be exported (counts / filters) |
| GET | `/api/postman/environment` | Postman environment with empty secret values |
| POST | `/api/postman/import` | `{ collection, preview?, storyKey? }` — imported cases are ready immediately |
| POST | `/api/postman/newman` | Export and run Newman server-side in `api-tests/` |
| POST | `/api/agent/command` | `{ text, projectId, action?, confirmProductionWrites?, confirmDelete? }` natural-language command. Modes: Discover / Generate / Execute / Validate / Analyze / Defect / Regression / Report. Phrasing like "Test creating a Contact without a LastName" builds and runs an ad hoc test (saved, tagged). `action: "test-this"` drives the home **Test an API** flow (sentence, Jira key, or uploaded file). Analyze is gated by story `classification` unless the user forces with "anyway"/"force"/"still" |

## Context docs, environment import, login

| Method | Path | Description |
| --- | --- | --- |
| GET/POST | `/api/projects/:id/context-docs` | List / add integration docs (`{ name, body }` or `{ name, filePath }` — local path only, no remote URL) |
| PUT/DELETE | `/api/projects/:id/context-docs/:docId` | Update / remove a context doc |
| POST | `/api/projects/:id/environment-import` | Apply a Postman environment JSON to Connections + optional `.env` credential fill (loopback) |
| POST | `/api/projects/:id/connection/login` | Start browser login (`sf org login web` / SFCC Account Manager) when CLI is available |

## Endpoints catalog

| Method | Path | Description |
| --- | --- | --- |
| GET/PUT | `/api/projects/:id/endpoints` | List / replace discovered or declared HTTP endpoints |
| POST | `/api/projects/:id/endpoints` | Add one endpoint |
| DELETE | `/api/projects/:id/endpoints/:eid` | Remove one |
| POST | `/api/projects/:id/endpoints/discover` | Discover from Salesforce / OpenAPI / collection hints |
| POST | `/api/projects/:id/endpoints/from-openapi` | Import paths from an OpenAPI document |
| POST | `/api/projects/:id/endpoints/from-postman` | Import paths from a Postman collection |

## HTTP lab (Try an API / environments)

Project-scoped via `projectId`. Used by Try an API and Connections environment management.

| Method | Path | Description |
| --- | --- | --- |
| GET/POST | `/api/lab/environments` | List / create Postman-style environments |
| PUT | `/api/lab/environments/:id` | Update values (`keep: true` preserves hidden secrets) |
| POST | `/api/lab/environments/:id/duplicate` | Copy |
| POST | `/api/lab/environments/:id/activate` | Set active environment for runs |
| DELETE | `/api/lab/environments/:id` | Delete |
| POST | `/api/lab/environments/import` | Import Postman environment JSON |
| GET | `/api/lab/environments/:id/export` | Export (secrets emptied) |
| GET/PUT/DELETE | `/api/lab/cookies` | Cookie jar |
| GET/DELETE | `/api/lab/history`, `/api/lab/history/:id` | Request history |
| GET/DELETE | `/api/lab/console` | Lab console log |
| POST | `/api/lab/curl` | Parse a curl command |
| POST | `/api/lab/snippets` | Generate curl / fetch / python / node snippets |
| GET/PUT | `/api/lab/settings` | Lab transport settings |
| GET | `/api/lab/collections` | Local / linked collections |
| GET | `/api/lab/collections/:id/tree` | Folder tree |
| POST | `/api/lab/collections/:id/folder` | Add folder |
| POST | `/api/lab/collections/:id/rename` | Rename item |
| POST | `/api/lab/collections/:id/delete-item` | Delete item |
| POST | `/api/lab/collections/:id/move` | Move item |
| GET | `/api/lab/collections/:id/request` | Load one request into the lab |
| PUT | `/api/lab/collections/:id/variables` | Update collection variables |
| POST | `/api/lab/graphql/introspect` | GraphQL introspection |
| POST | `/api/lab/ws/connect` | Open WebSocket session |
| GET | `/api/lab/ws/:id`, `/api/lab/ws/:id/events` | Session / events |
| POST | `/api/lab/ws/:id/send`, `/close` | Send / close |
| POST | `/api/lab/grpc/parse`, `/api/lab/grpc/call` | Parse proto / unary call |
| POST | `/api/lab/oauth/authorize-url` | Build OAuth authorize URL |
| GET/POST/PUT/DELETE | `/api/lab/mocks[/:id]` | Local mock servers |
| POST | `/api/lab/mocks/:id/start`, `/stop` | Start / stop mock |

Explorer `POST /api/explorer/execute` uses the same HTTP lab engine as Try an API (variables, auth apply, Commerce/Salesforce connectors).
