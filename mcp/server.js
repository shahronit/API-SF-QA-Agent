#!/usr/bin/env node
'use strict';
/**
 * Salesforce API QA Platform — MCP server (stdio, zero npm dependencies).
 *
 * Speaks Model Context Protocol over stdin/stdout and proxies tools to the
 * running platform REST API (QA_PLATFORM_URL, default http://127.0.0.1:4317).
 *
 * Cursor:  add to mcp.json (see mcp/README.md)
 * Claude:  add to claude_desktop_config.json or Claude Code MCP settings
 */
const readline = require('node:readline');
const { TOOLS, callTool } = require('./tools');
const { baseUrl } = require('./http');

const SERVER_INFO = {
  name: 'sf-api-qa-platform',
  version: '1.0.0',
};

function log(...args) {
  process.stderr.write(`[sf-api-qa-mcp] ${args.map(String).join(' ')}\n`);
}

function send(msg) {
  const json = JSON.stringify(msg);
  // Prefer Content-Length framing (compatible with hosts that expect LSP-style MCP).
  // Also works when hosts use newline-delimited JSON — many accept either.
  const payload = Buffer.from(json, 'utf8');
  process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`);
  process.stdout.write(payload);
}

function sendLine(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

// Some hosts (Cursor) use Content-Length; others use NDJSON. Detect from first inbound frame.
let framing = 'auto';

function reply(id, result) {
  const msg = { jsonrpc: '2.0', id, result };
  if (framing === 'line') sendLine(msg);
  else send(msg);
}

function replyError(id, code, message, data) {
  const msg = { jsonrpc: '2.0', id, error: { code, message, data } };
  if (framing === 'line') sendLine(msg);
  else send(msg);
}

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { method, id, params } = msg;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions: [
        'Drive the Salesforce API QA Platform via these tools.',
        'Platform must be running (npm start). Base URL: ' + baseUrl() + '.',
        'Never invent secrets. Never approve story suites or create Jira defects unless the user explicitly confirmed.',
        'Imported Postman tests are ready immediately; story-generated suites need approve_proposal with confirmed=true.',
      ].join(' '),
    });
    return;
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    log('handshake complete; platform=', baseUrl());
    return;
  }

  if (method === 'ping') {
    if (id !== undefined) reply(id, {});
    return;
  }

  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    try {
      const result = await callTool(name, args);
      reply(id, result);
    } catch (e) {
      reply(id, {
        content: [{
          type: 'text',
          text: JSON.stringify({
            error: e.message,
            status: e.status,
            body: e.body,
            action: e.code === 'PLATFORM_UNREACHABLE'
              ? 'Start the QA platform with npm start, then retry.'
              : 'Inspect the error and fix configuration or arguments.',
          }, null, 2),
        }],
        isError: true,
      });
    }
    return;
  }

  if (id !== undefined) {
    replyError(id, -32601, `Method not found: ${method}`);
  }
}

function dispatch(raw, fromFraming) {
  if (framing === 'auto') framing = fromFraming;
  let msg;
  try { msg = JSON.parse(raw); } catch (e) {
    log('bad json', e.message);
    return;
  }
  handle(msg).catch((e) => {
    log('handler error', e.message);
    if (msg && msg.id !== undefined) replyError(msg.id, -32603, e.message || String(e));
  });
}

// Content-Length buffer reader
let buf = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const s = buf.toString('utf8');
    const headerEnd = s.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const header = s.slice(0, headerEnd);
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        buf = buf.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      const start = headerEnd + 4;
      if (buf.length < start + len) return;
      const json = buf.subarray(start, start + len).toString('utf8');
      buf = buf.subarray(start + len);
      dispatch(json, 'length');
      continue;
    }
    // Fallback: newline-delimited JSON (no Content-Length yet)
    const nl = s.indexOf('\n');
    if (nl === -1) return;
    // If it looks like a header line, wait for more data
    if (/^Content-Length:/i.test(s.slice(0, nl).trim())) return;
    const line = s.slice(0, nl).trim();
    buf = buf.subarray(nl + 1);
    if (line.startsWith('{')) dispatch(line, 'line');
  }
});

process.stdin.on('end', () => process.exit(0));
process.stdin.resume();

log(`listening on stdio; QA_PLATFORM_URL=${baseUrl()}`);
