import type { AnchorCollection, AnchorMatchType, AnchorRule, AnchorTarget } from '../types/config';
import type { AnchorMatch } from '../types/assessment';

export interface AnchorMatchTarget {
  path: string;
  content?: string;
  /** Optional surface hint (`bash` for live Bash tool calls, `file` for file edits/reads). */
  kind?: 'file' | 'bash';
}

const DOC_EXT_RE = /\.(md|mdx|mdc|txt|rst|adoc)$/i;
const EXEC_EXT_RE =
  /\.(sh|bash|zsh|fish|ksh|ps1|bat|cmd|sql|psql|tf|tfvars|hcl|yml|yaml|ts|tsx|mts|cts|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|php|pl|lua|make|mk)$/i;
const EXEC_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'jenkinsfile',
  'justfile',
  'taskfile',
  'vagrantfile',
  'procfile',
]);
const EXEC_DIR_RE = /(^|\/)(scripts|bin|\.github\/workflows|\.git\/hooks)\//i;

/**
 * Determine whether a target represents a live Bash call or an executable/script/SQL/IaC/CI/code
 * file. Markdown and plain documentation files NEVER match `bash_or_exec`, preventing self-blocking
 * on generated instruction files such as `CLAUDE.md` / `AGENTS.md` / `HARD_STOPS.md`.
 */
export const isBashOrExecTarget = (target: AnchorMatchTarget): boolean => {
  if (target.kind === 'bash') return true;
  const normalized = (target.path ?? '').replace(/\\/g, '/');
  if (normalized === '<bash>' || normalized.startsWith('bash:')) return true;
  if (DOC_EXT_RE.test(normalized)) return false;
  if (EXEC_EXT_RE.test(normalized)) return true;
  const base = normalized.split('/').pop()?.toLowerCase() ?? '';
  if (EXEC_BASENAMES.has(base)) return true;
  if (EXEC_DIR_RE.test(normalized)) return true;
  if (typeof target.content === 'string' && target.content.trimStart().startsWith('#!'))
    return true;
  return false;
};

const ruleAppliesToTarget = (rule: AnchorRule, target: AnchorMatchTarget): boolean => {
  if (!rule.surface || rule.surface === 'any_file') return true;
  if (rule.surface === 'bash_or_exec') return isBashOrExecTarget(target);
  if (rule.surface === 'control_plane') return target.kind !== 'bash';
  return true;
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const globToRegex = (pattern: string) => {
  const escaped = escapeRegex(pattern).replace(/\\\*/g, '.*').replace(/\\\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
};

/**
 * Resolve match type: explicit `match` wins, then `regex:` prefix, then glob (`*`/`?`),
 * otherwise literal case-insensitive `substring`. Slash-wrapped path segments like `/auth/`
 * are NOT auto-classified as regex unless `match: 'regex'` or `regex:` prefix is explicit.
 */
const resolveMatchType = (pattern: string, match?: AnchorMatchType): AnchorMatchType => {
  if (match) return match;
  if (pattern.startsWith('regex:')) return 'regex';
  if (pattern.includes('*') || pattern.includes('?')) return 'glob';
  return 'substring';
};

const patternToRegex = (pattern: string, match: AnchorMatchType) => {
  if (match === 'regex') {
    if (pattern.startsWith('regex:')) {
      return new RegExp(pattern.slice(6), 'i');
    }
    if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) {
      return new RegExp(pattern.slice(1, -1), 'i');
    }
    return new RegExp(pattern, 'i');
  }
  if (match === 'glob') {
    return globToRegex(pattern);
  }
  return new RegExp(escapeRegex(pattern), 'i');
};

/** Check expressions at policy load time, even when no current target exercises the rule. */
export function validateAnchorPatterns(anchors: AnchorCollection): void {
  for (const rules of Object.values(anchors)) {
    for (const rule of rules) {
      for (const pattern of rule.patterns) {
        if (!pattern.trim()) throw new Error('Empty anchor pattern');
        const type = resolveMatchType(pattern, rule.match);
        if (type === 'regex') patternToRegex(pattern, type);
      }
    }
  }
}

const matchesTarget = (value: string | undefined, pattern: string, match: AnchorMatchType) => {
  if (!value) return false;
  if (match === 'substring') {
    return value.toLowerCase().includes(pattern.toLowerCase());
  }
  const regex = patternToRegex(pattern, match);
  return regex.test(value);
};

const targetFields = (target?: AnchorTarget) => {
  if (!target || target === 'any') return ['path', 'content'] as const;
  return [target] as const;
};

const matchRule = (rule: AnchorRule, targets: AnchorMatchTarget[], source?: string) => {
  const matches: AnchorMatch[] = [];
  const seen = new Set<string>();
  const fields = targetFields(rule.target);

  for (const target of targets) {
    if (!ruleAppliesToTarget(rule, target)) continue;
    const targetPath = (target.path ?? '').replace(/\\/g, '/');
    const dedupKey = `${rule.id}\0${targetPath}`;
    if (seen.has(dedupKey)) continue;

    let matched = false;
    for (const pattern of rule.patterns) {
      const matchType = resolveMatchType(pattern, rule.match);
      for (const field of fields) {
        const value = field === 'path' ? targetPath : target.content;
        if (matchesTarget(value, pattern, matchType)) {
          seen.add(dedupKey);
          matches.push({
            id: rule.id,
            reason: rule.reason,
            adjustment: rule.adjustment,
            pattern,
            target: field,
            source,
            enforce: rule.enforce,
            surface: rule.surface,
            targetPath,
          });
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
  }
  return matches;
};

export const matchAnchors = (
  anchors: AnchorCollection,
  targets: AnchorMatchTarget[],
): AnchorMatch[] => {
  const matches: AnchorMatch[] = [];
  for (const [category, rules] of Object.entries(anchors)) {
    for (const rule of rules) {
      matches.push(...matchRule(rule, targets, category));
    }
  }
  return matches;
};
