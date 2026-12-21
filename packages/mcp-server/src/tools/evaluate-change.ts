import path from 'path';
import type {
  AnchorCollection,
  AnchorMatchTarget,
  AutonomyDomain,
  EnforcementResult,
  HookProfile,
} from '@nsb/core';
import { appendEntry, evaluateChange, loadEffectivePolicy, matchAnchors } from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

export interface EvaluateChangeInput {
  targets: AnchorMatchTarget[];
  profile?: HookProfile;
  /** Optional override; defaults to workspace effective policy (built-ins + .mbf/custom-anchors + permissions). */
  anchors?: AnchorCollection;
  /** Optional workspace root override (defaults to process.cwd()). */
  root?: string;
  /** Optional ledger file override (defaults to $NSB_LEDGER or <root>/.mbf/ledger/runs.jsonl). */
  ledgerFile?: string;
  /** Optional domain hint for autonomy cap evaluation. */
  domain?: AutonomyDomain;
  /** Optional confidence score (0..1) for escalation-path evaluation. */
  confidenceScore?: number;
}

export interface EvaluateChangeToolResult extends EnforcementResult {
  error?: string;
  profile: HookProfile;
  ledgerLogged: boolean;
}

function isValidTarget(item: unknown): item is AnchorMatchTarget {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  const hasPath = typeof rec.path === 'string';
  const hasContent = typeof rec.content === 'string';
  if (!hasPath && !hasContent) return false;
  if (rec.path !== undefined && typeof rec.path !== 'string') return false;
  if (rec.content !== undefined && typeof rec.content !== 'string') return false;
  return true;
}

function recordEvaluation(
  ledgerPath: string,
  result: Omit<EvaluateChangeToolResult, 'ledgerLogged'>,
  meta: { targetsCount: number; paths: string[]; error?: string },
): boolean {
  try {
    appendEntry(ledgerPath, {
      kind: 'decision',
      actor: 'nsb-mcp',
      summary: `evaluate_change: ${result.verdict} (${result.profile})${meta.error ? ` [${meta.error}]` : ''}`,
      payload: {
        tool: 'evaluate_change',
        verdict: result.verdict,
        profile: result.profile,
        error: meta.error,
        targetsCount: meta.targetsCount,
        paths: meta.paths,
        reasons: result.reasons,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The enforcement decision an agent can query BEFORE acting: given file targets
 * (path/content) and an optional hook profile, load the workspace effective policy
 * (built-ins + .mbf/custom-anchors.yaml + permissions.deny/destructive_gates +
 * .mbf/mbf-governance.yaml), evaluate fail-closed, and auto-log every verdict to
 * `.mbf/ledger/runs.jsonl`.
 */
export const evaluateChangeTool = (input: EvaluateChangeInput): EvaluateChangeToolResult => {
  const workspaceRoot = input?.root ?? process.cwd();
  const effective = loadEffectivePolicy(workspaceRoot, {
    builtInAnchors: getBuiltInAnchors(),
    profileOverride: input?.profile,
  });
  const profile = effective.profile;
  const ledgerPath =
    input?.ledgerFile ??
    process.env.NSB_LEDGER ??
    path.join(effective.root, '.mbf', 'ledger', 'runs.jsonl');

  if (!input || !Array.isArray(input.targets) || !input.targets.every(isValidTarget)) {
    const failClosed: Omit<EvaluateChangeToolResult, 'ledgerLogged'> = {
      verdict: 'block',
      error: 'invalid_targets',
      profile,
      matches: [],
      enforceMatches: [],
      reasons: ['invalid_targets: targets must be an array of { path, content? } objects (fail-closed)'],
      totalAdjustment: 0,
      enforceAdjustment: 0,
    };
    const ledgerLogged = recordEvaluation(ledgerPath, failClosed, {
      targetsCount: Array.isArray(input?.targets) ? input.targets.length : -1,
      paths: [],
      error: 'invalid_targets',
    });
    return { ...failClosed, ledgerLogged };
  }

  const normalizedTargets: AnchorMatchTarget[] = input.targets.map((t) => ({
    path: t.path ?? '',
    content: t.content,
    kind: t.kind,
  }));
  const library = input.anchors ?? effective.anchors;
  const matches = matchAnchors(library, normalizedTargets);
  const enforcement = evaluateChange(matches, profile, {
    disabledHooks: effective.disabledHooks,
    autonomy: effective.config?.autonomy,
    domain: input.domain,
    targetPaths: normalizedTargets.map((t) => t.path).filter(Boolean),
    confidenceScore: input.confidenceScore,
  });
  const payload: Omit<EvaluateChangeToolResult, 'ledgerLogged'> = {
    ...enforcement,
    profile,
  };
  const ledgerLogged = recordEvaluation(ledgerPath, payload, {
    targetsCount: normalizedTargets.length,
    paths: normalizedTargets.map((t) => t.path).filter(Boolean),
  });
  return { ...payload, ledgerLogged };
};
