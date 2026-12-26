import path from 'path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { PolicyLoadError } from '@nsb/core';
import type {
  AnchorMatch,
  AutonomyConfig,
  AutonomyDomain,
  ConfidenceThresholds,
  LedgerKind,
} from '@nsb/core';
import { checkConfidence, type CheckConfidenceInput } from './tools/check-confidence';
import { verifyAutonomy } from './tools/verify-autonomy';
import { logDecision } from './tools/log-decision';
import { evaluateChangeTool, type EvaluateChangeInput } from './tools/evaluate-change';
import { listAnchors } from './tools/list-anchors';
import { auditQuery } from './tools/audit-query';

export const MCP_SERVER_NAME = 'north-star-build';
export const MCP_SERVER_VERSION = '2.28.0';

// Real MCP tool definitions (JSON Schema), wrapping the same pure governance
// functions the legacy HTTP server exposes.
export const MCP_TOOLS = [
  {
    name: 'check_confidence',
    description:
      'Compute an SSAP confidence assessment (base score, anchor adjustments, final level, recommendation) for a proposed change.',
    inputSchema: {
      type: 'object',
      properties: {
        config: {
          type: 'object',
          description: 'GovernanceConfig (needs confidence.factors/thresholds)',
        },
        anchors: { type: 'object', description: 'AnchorCollection (category -> rule[])' },
        factorScores: { type: 'object', description: 'map of factor -> raw 1..5 score' },
        targets: { type: 'array', description: 'AnchorMatchTarget[] ({ path?, content? })' },
      },
      required: ['config', 'anchors', 'factorScores', 'targets'],
    },
  },
  {
    name: 'verify_autonomy',
    description:
      'Evaluate confidence score against thresholds, workspace autonomy default_level, NBB domain caps (L2-L4), and escalation_paths.',
    inputSchema: {
      type: 'object',
      properties: {
        score: { type: 'number' },
        thresholds: {
          type: 'object',
          properties: {
            high: { type: 'number' },
            medium: { type: 'number' },
            low: { type: 'number' },
            uncertain: { type: 'number' },
          },
          required: ['high', 'medium', 'low', 'uncertain'],
        },
        domain: {
          type: 'string',
          enum: ['security', 'db_migration', 'prod_deploy', 'financial', 'general'],
          description:
            'Optional domain to apply NBB autonomy caps (financial L2, db_migration/prod_deploy L3, security L4)',
        },
        requestedLevel: {
          type: 'number',
          description:
            'Optional requested autonomy level (defaults to workspace autonomy.default_level)',
        },
        autonomy: { type: 'object', description: 'Optional AutonomyConfig override' },
        targetPaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional paths for domain inference',
        },
      },
      required: ['score'],
    },
  },
  {
    name: 'log_decision',
    description:
      'Append an autonomous decision to the tamper-evident run ledger (.mbf/ledger/runs.jsonl by default, or $NSB_LEDGER).',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        actor: { type: 'string' },
        model: { type: 'string' },
        costUsd: { type: 'number' },
        tokens: { type: 'number' },
        payload: {},
      },
    },
  },
  {
    name: 'evaluate_change',
    description:
      'Return the allow/warn/block enforcement verdict for proposed changes using workspace effective policy (built-ins + .mbf/custom-anchors.yaml + permissions) and auto-log to .mbf/ledger/runs.jsonl. Fails closed on invalid targets.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', pattern: '\\S' },
              content: { type: 'string' },
              kind: { type: 'string', enum: ['file', 'bash'] },
            },
            required: ['path'],
          },
        },
        requireProjectPolicy: {
          type: 'boolean',
          description: 'Require a valid project policy, no anchor override.',
        },
        expectedPolicyRevision: {
          type: 'string',
          pattern: '^[0-9a-f]{64}$',
          description: 'Require the exact project policy revision and profile.',
        },
        profile: {
          type: 'string',
          enum: ['minimal', 'standard', 'strict'],
          description: 'hook profile override (defaults to workspace profile)',
        },
        anchors: {
          type: 'object',
          description: 'optional AnchorCollection override; defaults to workspace effective policy',
        },
        domain: {
          type: 'string',
          enum: ['security', 'db_migration', 'prod_deploy', 'financial', 'general'],
        },
        confidenceScore: { type: 'number' },
      },
      required: ['targets'],
    },
  },
  {
    name: 'list_anchors',
    description:
      'Return the active workspace risk anchor library (built-ins + custom + compiled permissions) so an agent can introspect the active policy.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'audit_query',
    description:
      'Query the tamper-evident run ledger (filter by kind/since) and return counts + a spend summary.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'decision | run | spend | note' },
        since: { type: 'string', description: 'ISO-8601 lower bound (inclusive)' },
      },
    },
  },
];

function ledgerFile(): string {
  return process.env.NSB_LEDGER ?? path.join(process.cwd(), '.mbf', 'ledger', 'runs.jsonl');
}

/** Dispatch a tool call by name to the underlying governance function. Exported for tests. */
export function callTool(name: string, args: Record<string, unknown>): unknown {
  switch (name) {
    case 'check_confidence':
      return checkConfidence(args as unknown as CheckConfidenceInput);
    case 'verify_autonomy':
      return verifyAutonomy(
        args.score as number,
        args.thresholds as ConfidenceThresholds | undefined,
        {
          autonomy: args.autonomy as AutonomyConfig | undefined,
          domain: args.domain as AutonomyDomain | undefined,
          requestedLevel: typeof args.requestedLevel === 'number' ? args.requestedLevel : undefined,
          matches: Array.isArray(args.matches) ? (args.matches as AnchorMatch[]) : undefined,
          targetPaths: Array.isArray(args.targetPaths) ? (args.targetPaths as string[]) : undefined,
          root: typeof args.root === 'string' ? args.root : process.cwd(),
        },
      );
    case 'log_decision':
      return logDecision(args, { ledgerFile: ledgerFile() });
    case 'evaluate_change':
      return evaluateChangeTool({
        ...(args as unknown as EvaluateChangeInput),
        root: typeof args.root === 'string' ? args.root : process.cwd(),
        ledgerFile: typeof args.ledgerFile === 'string' ? args.ledgerFile : ledgerFile(),
      });
    case 'list_anchors':
      return listAnchors(typeof args.root === 'string' ? args.root : process.cwd());
    case 'audit_query':
      return auditQuery({
        ledgerFile: ledgerFile(),
        kind: args.kind as LedgerKind | undefined,
        since: args.since as string | undefined,
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** Build a real MCP server (stdio-ready) exposing the governance tools. */
export function createMcpServer(): Server {
  const server = new Server(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: MCP_TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    try {
      // Workspace and ledger overrides are library-only. The stdio host selects both.
      const input = { ...args };
      delete input.root;
      delete input.ledgerFile;
      const result = callTool(name, input);
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      const text =
        err instanceof PolicyLoadError
          ? JSON.stringify({ error: err.code })
          : `Error: ${(err as Error).message}`;
      return {
        content: [{ type: 'text', text }],
        isError: true,
      };
    }
  });

  return server;
}

/** Start the MCP server over stdio. stdout is the protocol channel — log to stderr. */
export async function startMcpServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[nsb-mcp] north-star-build MCP server ready on stdio');
}
