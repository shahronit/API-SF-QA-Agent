'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { TOOLS, callTool } = require('../../mcp/tools');

describe('mcp tools catalog', () => {
  it('exports unique tool names with inputSchema', () => {
    assert.ok(TOOLS.length >= 20);
    const names = new Set();
    for (const t of TOOLS) {
      assert.equal(typeof t.name, 'string');
      assert.ok(t.name.length > 0);
      assert.equal(typeof t.description, 'string');
      assert.equal(t.inputSchema.type, 'object');
      assert.equal(names.has(t.name), false, `duplicate tool ${t.name}`);
      names.add(t.name);
    }
    for (const required of [
      'health', 'list_projects', 'generate_tests', 'approve_proposal',
      'start_run', 'preview_defect', 'create_defect', 'import_postman',
    ]) {
      assert.ok(names.has(required), `missing ${required}`);
    }
  });

  it('refuses approve_proposal without confirmed=true', async () => {
    const r = await callTool('approve_proposal', { proposalId: 'PROP-x', confirmed: false });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Approval refused|confirmed/i);
  });

  it('refuses create_defect without confirmed=true', async () => {
    const r = await callTool('create_defect', {
      resultId: 'RES-x',
      confirmed: false,
      summary: 'x',
      description: 'y',
    });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /refused|confirmed/i);
  });

  it('unknown tool returns error result', async () => {
    const r = await callTool('not_a_real_tool', {});
    assert.equal(r.isError, true);
  });
});
