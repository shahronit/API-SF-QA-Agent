'use strict';
/**
 * MCP tool catalog + handlers for the Salesforce API QA Platform.
 * Guardrails: never invent secrets; never auto-approve story suites;
 * never create Jira defects without confirmed=true.
 */
const { api, baseUrl } = require('./http');

function textResult(data, isError = false) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: 'text', text }], isError: Boolean(isError) };
}

function needProject(args) {
  const id = args.projectId || process.env.QA_PROJECT_ID;
  if (!id) throw new Error('projectId is required (or set QA_PROJECT_ID). Use list_projects first.');
  return id;
}

const TOOLS = [
  {
    name: 'health',
    description: 'Check whether the Salesforce API QA Platform server is up and return version/time.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_projects',
    description: 'List QA platform projects with connection status and last-run stats.',
    inputSchema: { type: 'object', properties: { includeArchived: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'get_project',
    description: 'Get one project including workflow stage and connection summary.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'e.g. PRJ-002' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_connection',
    description: 'Read connection config for a project (booleans for secrets only — never secret values).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'test_connection',
    description: 'Test Salesforce / Jira / Commerce / HTTP connections for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        target: { type: 'string', description: 'Optional: salesforce | jira | commerce | http | all' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_stories',
    description: 'List Jira stories cached on a project with coverage and API-testing classification.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        q: { type: 'string' },
        status: { type: 'string' },
        pageSize: { type: 'number' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'sync_stories',
    description: 'Pull stories from Jira into the project (read-only for Jira).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, jql: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_story',
    description: 'Get one story with scenarios, tests, defects, proposals. Set refresh=true to re-read Jira.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        storyKey: { type: 'string' },
        refresh: { type: 'boolean' },
      },
      required: ['projectId', 'storyKey'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_context_doc',
    description: 'Add an integration document for generation (paste body or local filePath — no remote URLs).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        name: { type: 'string' },
        body: { type: 'string' },
        filePath: { type: 'string', description: 'Absolute local path only' },
      },
      required: ['projectId', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_context_docs',
    description: 'List integration context documents on a project.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'generate_tests',
    description: 'Generate an API test proposal from a Jira story and/or context docs. Does NOT approve or run. Human must approve story suites.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        storyKey: { type: 'string' },
        inputSource: { type: 'string', enum: ['jira', 'docs', 'jira+docs'], description: 'Default jira' },
        docIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_proposals',
    description: 'List test generation proposals for a project.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, status: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_proposal',
    description: 'Get a proposal detail including scenarios and analysis.',
    inputSchema: {
      type: 'object',
      properties: { proposalId: { type: 'string' }, projectId: { type: 'string' } },
      required: ['proposalId'],
      additionalProperties: false,
    },
  },
  {
    name: 'approve_proposal',
    description: 'Approve a story-suite proposal after human review. Requires confirmed=true. Never call unless the user explicitly asked to approve.',
    inputSchema: {
      type: 'object',
      properties: {
        proposalId: { type: 'string' },
        projectId: { type: 'string' },
        confirmed: { type: 'boolean', description: 'Must be true' },
        selected: { type: 'object', description: 'Optional scenario/test selection map' },
        suiteName: { type: 'string', description: 'Name saved on the Jira ticket with the approved scripts' },
        postToJira: { type: 'boolean' },
        runNow: { type: 'boolean' },
        postResultToJira: { type: 'boolean' },
      },
      required: ['proposalId', 'confirmed'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_testcases',
    description: 'List ready/imported/generated test cases for a project.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        q: { type: 'string' },
        storyKey: { type: 'string' },
        tag: { type: 'string' },
        status: { type: 'string' },
        priority: { type: 'string' },
        pageSize: { type: 'number' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'import_postman',
    description: 'Import a Postman collection JSON into the project as ready test cases (no approve step).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        collection: { type: 'object', description: 'Postman collection object' },
        storyKey: { type: 'string' },
        preview: { type: 'boolean' },
      },
      required: ['projectId', 'collection'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_environments',
    description: 'List Postman-style HTTP environments for a project (Connections environment files).',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' } },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_run',
    description: 'Start a test run. Default order is test case number unless a custom sequence exists. Does not create defects.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        testCaseIds: { type: 'array', items: { type: 'string' } },
        filter: { type: 'object' },
        label: { type: 'string' },
        executor: { type: 'string', enum: ['platform', 'postman', 'playwright', 'auto'] },
        resolveDependencies: { type: 'boolean' },
        postResultToJira: { type: 'boolean', description: 'Pass/fail comment only — not a defect' },
        confirmProductionWrites: { type: 'boolean' },
        confirmDelete: { type: 'boolean' },
        skipWrites: { type: 'boolean' },
        mode: { type: 'string', enum: ['failed'] },
        fromRunId: { type: 'string' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_run',
    description: 'Get run status and counts.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, runId: { type: 'string' } },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_run_results',
    description: 'List results for a run (pass/fail/blocked) with reasons.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        runId: { type: 'string' },
        status: { type: 'string' },
        pageSize: { type: 'number' },
      },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_run_analysis',
    description: 'Failure analysis, defect candidates, and regression hints for a run.',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string' }, runId: { type: 'string' } },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'compare_runs',
    description: 'Diff a run against the previous (or baseline) run: newly failing, fixed, flaky, slower.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        runId: { type: 'string' },
        baseline: { type: 'string', description: 'Run id or "previous"' },
      },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'quality_gate',
    description: 'CI quality gate for a run (pass rate, P0, blocked, new failures).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        runId: { type: 'string' },
        minPassRate: { type: 'number' },
        maxNewFailures: { type: 'number' },
        maxBlocked: { type: 'number' },
      },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'preview_defect',
    description: 'Draft a masked Jira defect for a failed result. Does not create anything in Jira.',
    inputSchema: {
      type: 'object',
      properties: { resultId: { type: 'string' }, projectId: { type: 'string' } },
      required: ['resultId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_defect',
    description: 'Create a Jira defect after preview. Requires confirmed=true and the user must have explicitly asked to create the defect.',
    inputSchema: {
      type: 'object',
      properties: {
        resultId: { type: 'string' },
        projectId: { type: 'string' },
        confirmed: { type: 'boolean' },
        summary: { type: 'string' },
        description: { type: 'string' },
        severity: { type: 'string' },
        priority: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' } },
        components: { type: 'array', items: { type: 'string' } },
        storyKey: { type: 'string' },
        linkToStory: { type: 'boolean' },
      },
      required: ['resultId', 'confirmed', 'summary', 'description'],
      additionalProperties: false,
    },
  },
  {
    name: 'test_this',
    description: 'Home "Test an API" flow: one sentence, Jira key, or create/run from stored matches. Optional production confirms.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        text: { type: 'string' },
        confirmProductionWrites: { type: 'boolean' },
        confirmDelete: { type: 'boolean' },
      },
      required: ['projectId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_command',
    description: 'Natural-language agent command (Discover/Generate/Execute/Analyze/Defect/Report, or ad hoc "Test …" scenarios).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        text: { type: 'string' },
        confirmProductionWrites: { type: 'boolean' },
        confirmDelete: { type: 'boolean' },
      },
      required: ['projectId', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'try_api',
    description: 'Execute one ad-hoc HTTP/Salesforce/Commerce request via the explorer (Try an API).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        method: { type: 'string' },
        path: { type: 'string' },
        headers: { type: 'object' },
        query: { type: 'object' },
        body: {},
        auth: { type: 'string' },
        apiType: { type: 'string' },
        confirmProductionWrites: { type: 'boolean' },
        confirmDelete: { type: 'boolean' },
      },
      required: ['projectId', 'method', 'path'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_report',
    description: 'Fetch an execution report (JSON by default).',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string' },
        runId: { type: 'string' },
        format: { type: 'string', enum: ['json', 'csv', 'html'] },
      },
      required: ['projectId', 'runId'],
      additionalProperties: false,
    },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case 'health':
      return textResult({ platform: baseUrl(), ...(await api('GET', '/api/health')) });
    case 'list_projects':
      return textResult(await api('GET', '/api/projects', { query: { includeArchived: args.includeArchived ? 'true' : undefined, pageSize: 100 } }));
    case 'get_project':
      return textResult(await api('GET', `/api/projects/${encodeURIComponent(args.projectId)}`));
    case 'get_connection':
      return textResult(await api('GET', `/api/projects/${encodeURIComponent(args.projectId)}/connection`));
    case 'test_connection':
      return textResult(await api('POST', `/api/projects/${encodeURIComponent(args.projectId)}/connection/test`, {
        body: args.target ? { target: args.target } : {},
      }));
    case 'list_stories':
      return textResult(await api('GET', '/api/stories', {
        projectId: needProject(args),
        query: { q: args.q, status: args.status, pageSize: args.pageSize || 50 },
      }));
    case 'sync_stories':
      return textResult(await api('POST', '/api/stories/sync', {
        projectId: needProject(args),
        body: { projectId: needProject(args), jql: args.jql },
      }));
    case 'get_story':
      return textResult(await api('GET', `/api/stories/${encodeURIComponent(args.storyKey)}`, {
        projectId: needProject(args),
        query: { refresh: args.refresh ? 'true' : undefined },
      }));
    case 'add_context_doc':
      return textResult(await api('POST', `/api/projects/${encodeURIComponent(needProject(args))}/context-docs`, {
        body: { name: args.name, body: args.body, filePath: args.filePath },
      }));
    case 'list_context_docs':
      return textResult(await api('GET', `/api/projects/${encodeURIComponent(needProject(args))}/context-docs`));
    case 'generate_tests':
      return textResult(await api('POST', '/api/generate', {
        body: {
          projectId: needProject(args),
          storyKey: args.storyKey,
          inputSource: args.inputSource || (args.storyKey ? 'jira' : 'docs'),
          docIds: args.docIds,
        },
      }));
    case 'list_proposals':
      return textResult(await api('GET', '/api/proposals', {
        projectId: needProject(args),
        query: { status: args.status, pageSize: 50 },
      }));
    case 'get_proposal':
      return textResult(await api('GET', `/api/proposals/${encodeURIComponent(args.proposalId)}`, {
        projectId: args.projectId,
      }));
    case 'approve_proposal': {
      if (args.confirmed !== true) {
        return textResult({
          error: 'Approval refused',
          action: 'Set confirmed=true only after the human explicitly asked to approve this proposal.',
        }, true);
      }
      return textResult(await api('POST', `/api/proposals/${encodeURIComponent(args.proposalId)}/approve`, {
        body: {
          projectId: args.projectId,
          selected: args.selected,
          suiteName: args.suiteName,
          postToJira: Boolean(args.postToJira),
          runNow: Boolean(args.runNow),
          postResultToJira: Boolean(args.postResultToJira),
        },
      }));
    }
    case 'list_testcases':
      return textResult(await api('GET', '/api/testcases', {
        projectId: needProject(args),
        query: {
          q: args.q, storyKey: args.storyKey, tag: args.tag, status: args.status,
          priority: args.priority, pageSize: args.pageSize || 100,
        },
      }));
    case 'import_postman':
      return textResult(await api('POST', '/api/postman/import', {
        body: {
          projectId: needProject(args),
          collection: args.collection,
          storyKey: args.storyKey,
          preview: Boolean(args.preview),
        },
      }));
    case 'list_environments':
      return textResult(await api('GET', '/api/lab/environments', { projectId: needProject(args) }));
    case 'start_run':
      return textResult(await api('POST', '/api/runs', {
        body: {
          projectId: needProject(args),
          testCaseIds: args.testCaseIds,
          filter: args.filter,
          label: args.label,
          executor: args.executor || 'platform',
          resolveDependencies: args.resolveDependencies !== false,
          postResultToJira: Boolean(args.postResultToJira),
          confirmProductionWrites: Boolean(args.confirmProductionWrites),
          confirmDelete: Boolean(args.confirmDelete),
          skipWrites: Boolean(args.skipWrites),
          mode: args.mode,
          fromRunId: args.fromRunId,
        },
      }));
    case 'get_run':
      return textResult(await api('GET', `/api/runs/${encodeURIComponent(args.runId)}`, { projectId: needProject(args) }));
    case 'get_run_results':
      return textResult(await api('GET', `/api/runs/${encodeURIComponent(args.runId)}/results`, {
        projectId: needProject(args),
        query: { status: args.status, pageSize: args.pageSize || 100 },
      }));
    case 'get_run_analysis':
      return textResult(await api('GET', `/api/runs/${encodeURIComponent(args.runId)}/analysis`, { projectId: needProject(args) }));
    case 'compare_runs':
      return textResult(await api('GET', `/api/runs/${encodeURIComponent(args.runId)}/compare`, {
        projectId: needProject(args),
        query: { baseline: args.baseline || 'previous' },
      }));
    case 'quality_gate':
      return textResult(await api('GET', `/api/runs/${encodeURIComponent(args.runId)}/gate`, {
        projectId: needProject(args),
        query: {
          minPassRate: args.minPassRate,
          maxNewFailures: args.maxNewFailures,
          maxBlocked: args.maxBlocked,
        },
      }));
    case 'preview_defect':
      return textResult(await api('POST', '/api/defects/preview', {
        projectId: args.projectId,
        body: { resultId: args.resultId, projectId: args.projectId },
      }));
    case 'create_defect': {
      if (args.confirmed !== true) {
        return textResult({
          error: 'Defect creation refused',
          action: 'Preview first, then call create_defect with confirmed=true only when the user explicitly asked to create the Jira defect.',
        }, true);
      }
      return textResult(await api('POST', '/api/defects', {
        body: {
          resultId: args.resultId,
          projectId: args.projectId,
          confirmed: true,
          summary: args.summary,
          description: args.description,
          severity: args.severity,
          priority: args.priority,
          labels: args.labels,
          components: args.components,
          storyKey: args.storyKey,
          linkToStory: args.linkToStory,
        },
      }));
    }
    case 'test_this':
      return textResult(await api('POST', '/api/agent/command', {
        body: {
          projectId: needProject(args),
          action: 'test-this',
          text: args.text,
          confirmProductionWrites: Boolean(args.confirmProductionWrites),
          confirmDelete: Boolean(args.confirmDelete),
        },
      }));
    case 'agent_command':
      return textResult(await api('POST', '/api/agent/command', {
        body: {
          projectId: needProject(args),
          text: args.text,
          confirmProductionWrites: Boolean(args.confirmProductionWrites),
          confirmDelete: Boolean(args.confirmDelete),
        },
      }));
    case 'try_api':
      return textResult(await api('POST', '/api/explorer/execute', {
        body: {
          projectId: needProject(args),
          method: args.method,
          path: args.path,
          headers: args.headers,
          query: args.query,
          body: args.body,
          auth: args.auth,
          apiType: args.apiType,
          confirmProductionWrites: Boolean(args.confirmProductionWrites),
          confirmDelete: Boolean(args.confirmDelete),
        },
      }));
    case 'get_report':
      return textResult(await api('GET', `/api/reports/${encodeURIComponent(args.runId)}`, {
        projectId: needProject(args),
        query: { format: args.format || 'json' },
      }));
    default:
      return textResult({ error: `Unknown tool: ${name}` }, true);
  }
}

module.exports = { TOOLS, callTool };
