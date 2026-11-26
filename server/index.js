'use strict';
/**
 * Salesforce API QA Platform — server entry point (Node.js 22+, zero dependencies).
 */
const http = require('node:http');
const { config, secretValues } = require('./config');
const { registerSecrets } = require('./lib/mask');
const { handle } = require('./http');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) {
  console.error(`Node.js ${process.versions.node} detected. This platform needs Node.js 22.5 or newer (built-in SQLite). Install the current LTS from https://nodejs.org and retry.`);
  process.exit(1);
}

registerSecrets(secretValues());

require('./routes/core');
require('./routes/endpoints');
require('./routes/stories');
require('./routes/tests');
require('./routes/runs');
require('./routes/defects');
require('./routes/data');
require('./routes/reports');
require('./routes/workflow');
require('./routes/http-lab');

async function main() {
  const retagged = require('./engine/salesforce-detect').retagExistingProjects();
  if (retagged.length) {
    console.log(`[org] Tagged ${retagged.length} project${retagged.length === 1 ? '' : 's'} as Experience Cloud B2B/B2C or SFCC B2B/B2C (separate orgs).`);
  }
  const scrubbed = require('./engine/env-apply').scrubProjectVariables();
  if (scrubbed) console.log(`[env] Moved private environment values out of ${scrubbed} project${scrubbed === 1 ? '' : 's'}; they stay in the stored environment file.`);
  const server = http.createServer((req, res) => { handle(req, res); });
  server.requestTimeout = 120000;
  server.listen(config.port, config.host, () => {
    console.log(`\n  Salesforce API QA Platform v${config.version}`);
    console.log(`  ➜  http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n`);
    if (config.host !== '127.0.0.1' && config.host !== 'localhost') {
      console.warn('  ⚠  HOST is not loopback. Put the app behind an authenticated reverse proxy (SSO) before exposing it.');
    }
  });
  const shutdown = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  main().catch((e) => { console.error('Failed to start:', e); process.exit(1); });
}

module.exports = { main };
