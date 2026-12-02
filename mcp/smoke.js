'use strict';
/** One-shot MCP handshake smoke (stdio Content-Length). */
const { spawn } = require('node:child_process');
const path = require('node:path');

const serverPath = path.join(__dirname, 'server.js');
const p = spawn(process.execPath, [serverPath], {
  cwd: path.join(__dirname, '..'),
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env },
});

let out = Buffer.alloc(0);
let err = '';
p.stderr.on('data', (d) => { err += d; });
p.stdout.on('data', (d) => {
  out = Buffer.concat([out, d]);
  const s = out.toString('utf8');
  if (s.includes('"tools"') && s.includes('health')) {
    const toolNames = [...s.matchAll(/"name"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
    const unique = [...new Set(toolNames)].filter((n) => n !== 'sf-api-qa-platform' && n !== 'smoke');
    console.log('MCP smoke OK — tools seen:', unique.filter((n) => !['initialize', 'tools/list'].includes(n)).length || unique.length);
    console.log(unique.slice(0, 40).join(', '));
    p.kill();
    process.exit(0);
  }
});

function send(obj) {
  const json = JSON.stringify(obj);
  const buf = Buffer.from(json, 'utf8');
  p.stdin.write(`Content-Length: ${buf.length}\r\n\r\n`);
  p.stdin.write(buf);
}

send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '0' },
  },
});

setTimeout(() => {
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
}, 50);

setTimeout(() => {
  console.error('MCP smoke TIMEOUT');
  console.error('stderr:', err);
  console.error('stdout:', out.toString('utf8').slice(0, 1500));
  p.kill();
  process.exit(1);
}, 4000);
