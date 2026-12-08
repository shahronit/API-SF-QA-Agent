'use strict';
/** Tiny newline-delimited MCP server for the client handshake test. */
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let nl;
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line.startsWith('{')) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { protocolVersion: '2024-11-05', serverInfo: { name: 'ndjson-mcp', version: '0' } },
      })}\n`);
    } else if (msg.method === 'tools/list') {
      process.stdout.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: [{ name: 'list_all_orgs', description: 'orgs' }] },
      })}\n`);
    }
  }
});
