import type { AutonomyConfig, HookProfile } from '../types/config';
import type { AnchorMatch } from '../types/assessment';

export type EnforcementVerdict = 'allow' | 'warn' | 'block';

export type AutonomyDomain = 'security' | 'db_migration' | 'prod_deploy' | 'financial' | 'general';

/** NBB automatic domain autonomy caps (L2-L4). */
export const AUTONOMY_DOMAIN_CAPS: Record<AutonomyDomain, number> = {
  financial: 2,
  db_migration: 3,
  prod_deploy: 3,
  security: 4,
  general: 6,
};

export interface DomainCapApplied {
  domain: AutonomyDomain;
  cap: number;
  requestedLevel: number;
  effectiveLevel: number;
}

export interface TriggeredEscalation {
  condition: string;
  action: string;
  blocking: boolean;
}

export interface AutonomyEvaluation {
  requestedLevel: number;
  effectiveLevel: number;
  domains: AutonomyDomain[];
  appliedCaps: DomainCapApplied[];
  triggeredEscalations: TriggeredEscalation[];
  requiresHumanApproval: boolean;
}

export interface EnforceOptions {
  /** Rule IDs or category names disabled via `hooks.disabled` (control_plane rules cannot be disabled). */
  disabledHooks?: string[];
  /** Autonomy policy (`default_level`, `escalation_paths`) from `.mbf/mbf-governance.yaml`. */
  autonomy?: AutonomyConfig;
  /** Optional explicit domain classification. */
  domain?: AutonomyDomain;
  /** Optional target file paths to infer sensitive domains (e.g. financial/payment). */
  targetPaths?: string[];
  /** Optional confidence score (0..1) used when evaluating `confidence < X` escalation paths. */
  confidenceScore?: number;
}

export interface EnforcementResult {
  verdict: EnforcementVerdict;
  matches: AnchorMatch[];
  /** Matches whose rule is block-worthy (`enforce: true`). */
  enforceMatches: AnchorMatch[];
  /** Matches suppressed by `hooks.disabled`. */
  suppressedMatches?: AnchorMatch[];
  /** Autonomy cap and escalation-path evaluation when autonomy policy is supplied. */
  autonomy?: AutonomyEvaluation;
  reasons: string[];
  totalAdjustment: number;
  enforceAdjustment: number;
}

/** Cumulative enforced adjustment at/below this (standard profile) is high-risk. */
export const STANDARD_BLOCK_THRESHOLD = -0.4;

const FINANCIAL_PATH_RE = /(^|[/_.-])(payment|payments|billing|stripe|invoice|invoices|checkout|payout|payouts)([/_.-]|$)/i;
const DB_MIGRATION_IDS = new Set(['schema_migration', 'drop_database', 'force_reset']);
const PROD_DEPLOY_IDS = new Set(['ci_cd_changes', 'docker_changes', 'destroy_infra', 'force_push']);
const BLOCKING_ESCALATION_RE = /require_.*(approval|review)|block|halt|deny|stop/i;

export function inferAutonomyDomains(matches: AnchorMatch[], targetPaths: string[] = []): AutonomyDomain[] {
  const domains = new Set<AutonomyDomain>();
  for (const m of matches) {
    if (m.source === 'security') domains.add('security');
    if (DB_MIGRATION_IDS.has(m.id)) domains.add('db_migration');
    if (PROD_DEPLOY_IDS.has(m.id)) domains.add('prod_deploy');
    if (m.targetPath && FINANCIAL_PATH_RE.test(m.targetPath)) domains.add('financial');
  }
  for (const p of targetPaths) {
    if (FINANCIAL_PATH_RE.test(p)) domains.add('financial');
  }
  return [...domains];
}

function matchesEscalationCondition(
  condition: string,
  ctx: { matches: AnchorMatch[]; domains: AutonomyDomain[]; confidenceScore?: number },
): boolean {
  const trimmed = condition.trim();
  const confMatch = trimmed.match(/^confidence\s*(<=|<)\s*([0-9]+(?:\.[0-9]+)?)$/i);
  if (confMatch) {
    if (typeof ctx.confidenceScore !== 'number' || !Number.isFinite(ctx.confidenceScore)) return false;
    const threshold = Number(confMatch[2]);
    return confMatch[1] === '<=' ? ctx.confidenceScore <= threshold : ctx.confidenceScore < threshold;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'anchor_triggered') return ctx.matches.length > 0;
  if (lower === 'security_anchor' || lower === 'security') {
    return ctx.domains.includes('security') || ctx.matches.some((m) => m.source === 'security');
  }
  if (lower === 'hard_stop' || lower === 'hard_stops') {
    return ctx.matches.some((m) => m.source === 'hard_stops' || m.surface === 'bash_or_exec');
  }
  if (lower === 'control_plane') {
    return ctx.matches.some((m) => m.source === 'control_plane' || m.surface === 'control_plane');
  }
  if (lower === 'db_migration' || lower === 'prod_deploy' || lower === 'financial') {
    return ctx.domains.includes(lower as AutonomyDomain);
  }
  return ctx.matches.some((m) => m.id.toLowerCase() === lower || (m.source ?? '').toLowerCase() === lower);
}

/**
 * Evaluate NBB autonomy defaults, domain caps (financial L2, db_migration/prod_deploy L3,
 * security L4), and configured escalation paths. Pure and shared by `enforce.ts` and `verify-autonomy.ts`.
 */
export function evaluateAutonomyPolicy(input: {
  autonomy?: AutonomyConfig;
  requestedLevel?: number;
  domain?: AutonomyDomain;
  matches?: AnchorMatch[];
  targetPaths?: string[];
  confidenceScore?: number;
}): AutonomyEvaluation {
  const matches = input.matches ?? [];
  const requestedLevel = input.requestedLevel ?? input.autonomy?.default_level ?? 3;
  const domainSet = new Set<AutonomyDomain>(inferAutonomyDomains(matches, input.targetPaths));
  if (input.domain && input.domain !== 'general') domainSet.add(input.domain);
  const domains = [...domainSet];

  let effectiveLevel = requestedLevel;
  const appliedCaps: DomainCapApplied[] = [];
  for (const domain of domains) {
    const cap = AUTONOMY_DOMAIN_CAPS[domain];
    if (requestedLevel > cap) {
      effectiveLevel = Math.min(effectiveLevel, cap);
      appliedCaps.push({ domain, cap, requestedLevel, effectiveLevel: cap });
    }
  }

  const triggeredEscalations: TriggeredEscalation[] = [];
  for (const pathRule of input.autonomy?.escalation_paths ?? []) {
    if (matchesEscalationCondition(pathRule.condition, { matches, domains, confidenceScore: input.confidenceScore })) {
      triggeredEscalations.push({
        condition: pathRule.condition,
        action: pathRule.action,
        blocking: BLOCKING_ESCALATION_RE.test(pathRule.action),
      });
    }
  }

  const requiresHumanApproval =
    appliedCaps.length > 0 || triggeredEscalations.some((e) => e.blocking);

  return {
    requestedLevel,
    effectiveLevel,
    domains,
    appliedCaps,
    triggeredEscalations,
    requiresHumanApproval,
  };
}

/**
 * Deterministic enforcement decision from matched anchors + hook profile + optional autonomy/disabled hooks.
 * This is what turns "advisory" governance into an ENFORCED gate: callers (the git
 * pre-commit hook, the Claude Code PreToolUse hook, MCP, CI) block when `verdict === 'block'`.
 *
 * Only **enforced** anchors (`enforce: true`), blocking escalation paths, or exceeded domain caps
 * can cause a block — so ordinary code that merely trips an advisory anchor is never blocked, only flagged:
 *
 * - minimal:  never blocks — warn only.
 * - standard: blocks on enforced security/control_plane match, enforced total <= -0.40,
 *             blocking escalation path, or exceeded domain autonomy cap.
 * - strict:   blocks on ANY enforced match, blocking escalation path, or exceeded domain autonomy cap.
 *
 * Advisory-only matches (no enforced match or blocking escalation present) downgrade to `warn`.
 */
export function evaluateChange(
  matches: AnchorMatch[],
  profile: HookProfile,
  options?: EnforceOptions,
): EnforcementResult {
  const disabled = new Set(
    (options?.disabledHooks ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean),
  );
  const activeMatches: AnchorMatch[] = [];
  const suppressedMatches: AnchorMatch[] = [];

  for (const m of matches) {
    const isControlPlane = m.source === 'control_plane' || m.surface === 'control_plane';
    const isDisabled =
      !isControlPlane &&
      (disabled.has(m.id.toLowerCase()) || (m.source ? disabled.has(m.source.toLowerCase()) : false));
    if (isDisabled) {
      suppressedMatches.push(m);
    } else {
      activeMatches.push(m);
    }
  }

  const totalAdjustment = activeMatches.reduce((sum, m) => sum + m.adjustment, 0);
  const enforceMatches = activeMatches.filter((m) => m.enforce);
  const enforceAdjustment = enforceMatches.reduce((sum, m) => sum + m.adjustment, 0);
  const reasons = activeMatches.map(
    (m) =>
      `${m.source ?? 'anchor'}/${m.id} [${m.target}]${m.enforce ? ' (enforced)' : ''} ${m.reason} (${m.adjustment})`,
  );

  const hasAutonomyContext = Boolean(
    options?.autonomy ||
      (options?.domain && options.domain !== 'general') ||
      typeof options?.confidenceScore === 'number' ||
      (options?.targetPaths && options.targetPaths.some((p) => FINANCIAL_PATH_RE.test(p))),
  );
  const autonomyEval = hasAutonomyContext
    ? evaluateAutonomyPolicy({
        autonomy: options?.autonomy,
        domain: options?.domain,
        matches: activeMatches,
        targetPaths: options?.targetPaths,
        confidenceScore: options?.confidenceScore,
      })
    : undefined;

  if (autonomyEval) {
    for (const cap of autonomyEval.appliedCaps) {
      reasons.push(
        `autonomy/${cap.domain} (enforced) requested L${cap.requestedLevel} exceeds max domain cap L${cap.cap}`,
      );
    }
    for (const esc of autonomyEval.triggeredEscalations) {
      reasons.push(
        `escalation/${esc.condition}${esc.blocking ? ' (enforced)' : ''} -> ${esc.action}`,
      );
    }
  }

  const blockingEscalation = Boolean(autonomyEval?.triggeredEscalations.some((e) => e.blocking));
  const blockingDomainCap = Boolean(
    autonomyEval &&
      autonomyEval.appliedCaps.length > 0 &&
      (enforceMatches.length > 0 ||
        Boolean(options?.domain && options.domain !== 'general') ||
        autonomyEval.domains.includes('financial')),
  );

  if (activeMatches.length === 0 && !blockingEscalation && !blockingDomainCap && (autonomyEval?.triggeredEscalations.length ?? 0) === 0) {
    return {
      verdict: 'allow',
      matches: activeMatches,
      enforceMatches,
      ...(suppressedMatches.length > 0 ? { suppressedMatches } : {}),
      ...(autonomyEval ? { autonomy: autonomyEval } : {}),
      reasons,
      totalAdjustment,
      enforceAdjustment,
    };
  }

  let verdict: EnforcementVerdict;
  if (profile === 'minimal') {
    verdict = 'warn';
  } else if (blockingEscalation || blockingDomainCap) {
    verdict = 'block';
  } else if (enforceMatches.length === 0) {
    verdict = 'warn';
  } else if (profile === 'strict') {
    verdict = 'block';
  } else {
    const hasImmediateBlock = enforceMatches.some(
      (m) => m.source === 'security' || m.source === 'control_plane' || m.surface === 'control_plane',
    );
    verdict =
      hasImmediateBlock || enforceAdjustment <= STANDARD_BLOCK_THRESHOLD ? 'block' : 'warn';
  }

  return {
    verdict,
    matches: activeMatches,
    enforceMatches,
    ...(suppressedMatches.length > 0 ? { suppressedMatches } : {}),
    ...(autonomyEval ? { autonomy: autonomyEval } : {}),
    reasons,
    totalAdjustment,
    enforceAdjustment,
  };
}
