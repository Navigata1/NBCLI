import type {
  AnchorCollection,
  AnchorRule,
  BudgetConfig,
  ConfidenceThresholds,
  HookProfile,
  PermissionConfig,
} from '@nsb/core';

export const formatThresholds = (thresholds: ConfidenceThresholds) => {
  const uncertainPart =
    thresholds.uncertain > 0
      ? `Uncertain <= ${thresholds.uncertain.toFixed(2)} (or < ${thresholds.low.toFixed(2)})`
      : `Uncertain < ${thresholds.low.toFixed(2)}`;
  return `High >= ${thresholds.high.toFixed(2)} | Medium >= ${thresholds.medium.toFixed(2)} | Low >= ${thresholds.low.toFixed(2)} | ${uncertainPart}`;
};

const formatPatternPreview = (pattern: string): string =>
  pattern.startsWith('regex:') ? `/${pattern.slice(6)}/` : pattern;

const summarizeRule = (rule: AnchorRule): string => {
  const scope = rule.surface ?? rule.target ?? 'any';
  const mode = rule.enforce ? 'enforced' : 'advisory';
  const adj = rule.adjustment.toFixed(2);
  // Path-targeted rules and bash_or_exec rules cannot self-trigger on Markdown instruction files,
  // so emit their concrete patterns verbatim. For general content/any rules, emit the concrete
  // rule id, reason, and trigger count so the model sees every active rule without embedding raw
  // content trigger strings into CLAUDE.md/AGENTS.md.
  const safeToShowPatterns = rule.target === 'path' || rule.surface === 'bash_or_exec';
  if (safeToShowPatterns && rule.patterns.length > 0) {
    const shown = rule.patterns.slice(0, 4).map(formatPatternPreview).join(', ');
    const more = rule.patterns.length > 4 ? `, +${rule.patterns.length - 4} more` : '';
    return `  - ${rule.id} [${scope}, ${mode}, ${adj}]: ${shown}${more}`;
  }
  return `  - ${rule.id} [${scope}, ${mode}, ${adj}]: ${rule.reason} (${rule.patterns.length} pattern${rule.patterns.length === 1 ? '' : 's'})`;
};

export const summarizeAnchors = (anchors: AnchorCollection) => {
  const entries = Object.entries(anchors).filter(([, rules]) => rules.length > 0);
  if (entries.length === 0) return 'none';
  return entries
    .map(([category, rules]) => {
      const header = `${category} (${rules.length})`;
      const detail = rules.map(summarizeRule).join('\n');
      return `- ${header}\n${detail}`;
    })
    .join('\n');
};

const HOOK_PROFILE_RULES: Record<HookProfile, string[]> = {
  minimal: [
    'Format changed files before reporting done.',
    'Confirm before deleting or overwriting tracked files.',
  ],
  standard: [
    'Format + lint changed files before reporting done.',
    'Type-check the package you changed.',
    'Confirm before deleting/overwriting tracked files or touching more than one package.',
    'Re-state the task before edits when confidence is below "high".',
  ],
  strict: [
    'Format + lint + type-check + run the focused test set before reporting done.',
    'Block edits to security/secret/auth/payment paths without explicit human approval (see anchors).',
    'Confirm before ANY destructive or outward-facing action; never use skip-permissions modes.',
    'Emit a CONFIDENCE ASSESSMENT before edits; stop and ask when level is "low" or "uncertain".',
    'Record each autonomous decision to the run ledger.',
  ],
};

export const describeHookProfile = (profile: HookProfile): string[] =>
  HOOK_PROFILE_RULES[profile] ?? HOOK_PROFILE_RULES.standard;

export const formatBudgets = (budgets?: BudgetConfig): string | null => {
  if (!budgets) return null;
  const currency = budgets.currency ?? 'USD';
  const parts: string[] = [];
  if (budgets.per_run_usd != null) parts.push(`per-run <= ${budgets.per_run_usd} ${currency}`);
  if (budgets.per_project_usd != null) parts.push(`per-project <= ${budgets.per_project_usd} ${currency}`);
  if (budgets.per_run_tokens != null) parts.push(`per-run <= ${budgets.per_run_tokens} tokens`);
  if (parts.length === 0) return null;
  const warn = Math.round((budgets.warn_at ?? 0.8) * 100);
  return `${parts.join(' | ')} (warn at ${warn}%)`;
};

export const formatPermissions = (permissions?: PermissionConfig): string[] => {
  if (!permissions) return [];
  const lines: string[] = [];
  if (permissions.allow?.length) lines.push(`Allowed: ${permissions.allow.join(', ')}`);
  if (permissions.deny?.length) lines.push(`Denied: ${permissions.deny.join(', ')}`);
  if (permissions.destructive_gates?.length)
    lines.push(`Always confirm: ${permissions.destructive_gates.join(', ')}`);
  return lines;
};
