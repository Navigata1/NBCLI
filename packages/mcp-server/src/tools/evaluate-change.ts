import path from 'path';
import type {
  AnchorCollection,
  AnchorMatchTarget,
  AutonomyDomain,
  CheckErrorCode,
  EffectivePolicy,
  EnforcementResult,
  HookProfile,
} from '@nsb/core';
import {
  appendEntry,
  blockedCheck,
  evaluateChange,
  isAnchorOverride,
  isChangeTarget,
  loadEffectivePolicy,
  matchAnchors,
  PolicyLoadError,
  resolveEffectiveProfile,
} from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

export interface EvaluateChangeInput {
  targets: AnchorMatchTarget[];
  profile?: HookProfile;
  /** Require a complete workspace policy. A revision pin implies this as well. */
  requireProjectPolicy?: boolean;
  expectedPolicyRevision?: string;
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
  policyRevision?: string;
  ledgerLogged: boolean;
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
        policyRevision: result.policyRevision,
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
  const ledgerPath =
    input?.ledgerFile ??
    process.env.NSB_LEDGER ??
    path.resolve(workspaceRoot, '.mbf', 'ledger', 'runs.jsonl');
  const fail = (
    error: CheckErrorCode,
    profile = resolveEffectiveProfile(undefined, input?.profile),
  ) => {
    const failClosed = blockedCheck(error, profile);
    const ledgerLogged = recordEvaluation(ledgerPath, failClosed, {
      targetsCount: Array.isArray(input?.targets) ? input.targets.length : -1,
      paths: [],
      error,
    });
    return { ...failClosed, ledgerLogged };
  };

  const required = input?.requireProjectPolicy || input?.expectedPolicyRevision !== undefined;
  const override = input?.anchors;
  const hasOverride = override !== undefined;
  if (
    (input?.requireProjectPolicy !== undefined &&
      typeof input.requireProjectPolicy !== 'boolean') ||
    (hasOverride && (required || !isAnchorOverride(override)))
  ) {
    return fail('invalid_policy');
  }
  let effective: EffectivePolicy;
  try {
    effective = loadEffectivePolicy(workspaceRoot, {
      builtInAnchors: getBuiltInAnchors(),
      profileOverride: input?.profile,
      requireProjectPolicy: input?.requireProjectPolicy,
      expectedPolicyRevision: input?.expectedPolicyRevision,
    });
  } catch (error) {
    return fail(error instanceof PolicyLoadError ? error.code : 'invalid_policy');
  }
  const profile = effective.profile;
  if (
    !Array.isArray(input?.targets) ||
    !input.targets.length ||
    !input.targets.every(isChangeTarget)
  ) {
    return fail('invalid_targets', profile);
  }

  const library = hasOverride ? override : effective.anchors;
  const matches = matchAnchors(library, input.targets);
  const enforcement = evaluateChange(matches, profile, {
    disabledHooks: effective.disabledHooks,
    autonomy: effective.config?.autonomy,
    domain: input.domain,
    targetPaths: input.targets.map((t) => t.path).filter((p) => p !== '<bash>'),
    confidenceScore: input.confidenceScore,
  });
  const payload: Omit<EvaluateChangeToolResult, 'ledgerLogged'> = {
    ...enforcement,
    profile,
    policyRevision: hasOverride ? undefined : effective.policyRevision,
  };
  const ledgerLogged = recordEvaluation(ledgerPath, payload, {
    targetsCount: input.targets.length,
    paths: input.targets.map((t) => t.path),
  });
  return { ...payload, ledgerLogged };
};
