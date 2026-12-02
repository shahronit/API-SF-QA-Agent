# Salesforce API QA Platform — MCP server

Zero-dependency Model Context Protocol (MCP) server that exposes this app’s REST API as tools for **Cursor**, **Claude Desktop**, and **Claude Code**.

The platform process must already be running (`npm start`). This MCP process is a thin stdio proxy — it does not start the HTTP server.

## Requirements

- Node.js 22.5+ (same as the platform)
- Platform listening at `QA_PLATFORM_URL` (default `http://127.0.0.1:4317`; this workspace often uses **4318** — match `PORT` in `.env`)

## Quick smoke test

```bash
# Terminal 1 — platform
npm start

# Terminal 2 — list tools via a one-shot initialize + tools/list
node -e "const {spawn}=require('child_process'); const p=spawn('node',['mcp/server.js'],{stdio:['pipe','pipe','inherit']}); let b=''; p.stdout.on('data',d=>{b+=d; if(b.includes('tools')){console.log(b.slice(0,2000)); p.kill();}}); const req=JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'smoke',version:'0'}}}); p.stdin.write('Content-Length: '+Buffer.byteLength(req)+'\r\n\r\n'+req); setTimeout(()=>{const t=JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list',params:{}}); p.stdin.write('Content-Length: '+Buffer.byteLength(t)+'\r\n\r\n'+t);},300);"
```

Or: `npm run mcp` (leaves the server on stdio for a host to attach).

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `QA_PLATFORM_URL` | `http://127.0.0.1:4317` | Platform base URL |
| `QA_PROJECT_ID` | — | Default `projectId` when a tool omits it |
| `QA_MCP_TIMEOUT_MS` | `120000` | Per-request timeout |
| `APP_USER` | — | Optional `X-Forwarded-User` for audit |

## Step-by-step: add MCP + Skill to your Cursor account

Do this once per machine. After it works in this repo, use the **global** steps so the same MCP/skill are available in every Cursor project.

### Before you start

1. Install **Node.js 22.5+** and confirm it is on your PATH:
   ```powershell
   node -v
   ```
2. Open this repo in Cursor (**File → Open Folder** → `SF API`).
3. Start the QA platform in a terminal (keep it running while you use the MCP):
   ```powershell
   npm start
   ```
   Note the port from `.env` (`PORT=4318` in this workspace; default elsewhere is `4317`).

---

### A. Add the MCP server (tools Agent can call)

You only need **one** of the two scopes below. Project is already set up in this repo; use Global if you want it on your Cursor account for all folders.

#### Option 1 — This project only (already done here)

1. Confirm the file exists: `.cursor/mcp.json` in the repo root.
2. Open it and check `QA_PLATFORM_URL` matches your `PORT` (e.g. `http://127.0.0.1:4318`).
3. Save if you changed anything.

#### Option 2 — Your Cursor account / all projects (global)

1. Open (or create) your **user** MCP config:
   - Windows: `%USERPROFILE%\.cursor\mcp.json`  
     Example: `C:\Users\ro.shah\.cursor\mcp.json`
   - macOS / Linux: `~/.cursor/mcp.json`
2. Merge this server into the existing `"mcpServers"` object (keep any servers you already have, such as Playwright or Salesforce DX):

   ```json
   {
     "mcpServers": {
       "sf-api-qa-platform": {
         "command": "node",
         "args": [
           "C:/Users/ro.shah/Desktop/SF API/mcp/server.js"
         ],
         "env": {
           "QA_PLATFORM_URL": "http://127.0.0.1:4318"
         }
       }
     }
   }
   ```

3. Change the `args` path to the **absolute** path of `mcp/server.js` on your machine (use forward slashes on Windows).
4. Set `QA_PLATFORM_URL` to match `PORT` whenever you run the platform.
5. Save the file.

#### Turn it on in Cursor

1. Open **Customize** in the Cursor sidebar (or **Cursor Settings → MCP / Tools** on older builds).
2. Open **MCPs**.
3. Find **`sf-api-qa-platform`** and ensure it is **enabled** (toggle on).
4. If it does not appear: fully quit Cursor and reopen the app, then check MCPs again.
5. Optional check: **View → Output**, choose **MCP Logs**, and confirm the server started without errors.
6. In Agent chat, open the tools list and confirm tools like `health`, `list_projects`, `generate_tests` are listed.

**Quick verify in chat:** ask Agent: “Use the sf-api-qa-platform MCP `health` tool.” You should get a JSON health payload (platform must be running).

Project and global configs are **merged**. If the same name exists in both, the **project** `.cursor/mcp.json` wins.

Official Cursor MCP help: [cursor.com/docs/mcp](https://cursor.com/docs/mcp) · [cursor.com/help/customization/mcp](https://cursor.com/help/customization/mcp)

---

### B. Add the Agent Skill (workflow instructions)

The skill teaches approve → run → defect rules. MCP gives the tools; the skill tells Agent when/how to use them.

#### Option 1 — This project only (already done here)

Confirm the folder exists:

` .cursor/skills/sf-api-qa-platform/SKILL.md `

No extra steps — Cursor loads project skills automatically for this workspace.

#### Option 2 — Your Cursor account / all projects (personal skill)

1. Create the personal skills folder if needed:
   - Windows: `%USERPROFILE%\.cursor\skills\`
   - macOS / Linux: `~/.cursor/skills/`
2. Copy the portable skill into it:

   **PowerShell**
   ```powershell
   New-Item -ItemType Directory -Force "$env:USERPROFILE\.cursor\skills" | Out-Null
   Copy-Item -Recurse -Force `
     "C:\Users\ro.shah\Desktop\SF API\skills\sf-api-qa-platform" `
     "$env:USERPROFILE\.cursor\skills\sf-api-qa-platform"
   ```

   **macOS / Linux**
   ```bash
   mkdir -p ~/.cursor/skills
   cp -R "/path/to/SF API/skills/sf-api-qa-platform" ~/.cursor/skills/
   ```

3. Confirm this file exists: `~/.cursor/skills/sf-api-qa-platform/SKILL.md`
4. Restart Cursor (or start a new Agent chat).
5. In chat you can say: “Use the sf-api-qa-platform skill” — or ask to generate/run API tests; Agent should pick it up from the description.

Do **not** put skills under `~/.cursor/skills-cursor/` (reserved for Cursor built-ins).

---

### C. Checklist

| Step | Done when |
| --- | --- |
| Platform running | Browser opens `http://127.0.0.1:4318` (or your `PORT`) |
| MCP in Customize → MCPs | `sf-api-qa-platform` toggled on, no red error |
| Tools visible | Agent tools list includes `health`, `list_projects`, … |
| Skill installed | Project and/or `~/.cursor/skills/sf-api-qa-platform/SKILL.md` present |
| End-to-end | Agent `health` succeeds while `npm start` is up |

### Troubleshooting

| Symptom | Fix |
| --- | --- |
| MCP missing in Customize | Quit Cursor fully and reopen; check JSON commas in `mcp.json` |
| Tools fail / unreachable | Run `npm start`; match `QA_PLATFORM_URL` to `PORT` |
| `node` not found | Use full path to `node.exe` in `"command"`, or fix PATH and restart Cursor |
| Wrong project tools | Project `.cursor/mcp.json` overrides global for the same server name |
| Skill never used | Mention `sf-api-qa-platform` in the prompt; confirm `SKILL.md` frontmatter `name` / `description` |

Example snippet file: [`mcp.json.example`](./mcp.json.example).

## Claude Desktop install

Edit Claude Desktop config (`claude_desktop_config.json`):

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "sf-api-qa-platform": {
      "command": "node",
      "args": ["C:/Users/ro.shah/Desktop/SF API/mcp/server.js"],
      "env": {
        "QA_PLATFORM_URL": "http://127.0.0.1:4318"
      }
    }
  }
}
```

Restart Claude Desktop after saving.

## Claude Code / Claude skills

1. Keep this MCP entry in Claude Code MCP settings (same JSON shape as Desktop).
2. Copy the skill folder:

```bash
# Project (repo)
cp -r skills/sf-api-qa-platform .claude/skills/

# Or personal Claude skills
cp -r skills/sf-api-qa-platform ~/.claude/skills/
```

On Windows PowerShell:

```powershell
Copy-Item -Recurse skills\sf-api-qa-platform .claude\skills\
# or
Copy-Item -Recurse skills\sf-api-qa-platform $env:USERPROFILE\.claude\skills\
```

Cursor already has the same skill at `.cursor/skills/sf-api-qa-platform/`.

## Guardrails (enforced in tools)

- **Never invent secrets** — connection tools return booleans for secret presence only.
- **`approve_proposal`** requires `confirmed=true` and an explicit human request to approve.
- **`create_defect`** requires `confirmed=true` after `preview_defect`; never auto-file Jira bugs.
- Production writes / DELETE need the same confirm flags as the HTTP API.

## Tool catalog (summary)

| Area | Tools |
| --- | --- |
| Health / projects | `health`, `list_projects`, `get_project`, `get_connection`, `test_connection` |
| Stories / docs | `list_stories`, `sync_stories`, `get_story`, `add_context_doc`, `list_context_docs` |
| Generate / approve | `generate_tests`, `list_proposals`, `get_proposal`, `approve_proposal` |
| Tests / import | `list_testcases`, `import_postman`, `list_environments` |
| Runs / report | `start_run`, `get_run`, `get_run_results`, `get_run_analysis`, `compare_runs`, `quality_gate`, `get_report` |
| Defects | `preview_defect`, `create_defect` |
| Agent / explorer | `test_this`, `agent_command`, `try_api` |

Full schemas: `mcp/tools.js`.

## Files

```
mcp/
  server.js           stdio MCP (JSON-RPC)
  tools.js            tool definitions + HTTP handlers
  http.js             fetch client to the platform
  mcp.json.example    Cursor / Claude host snippet
  README.md           this file
```
