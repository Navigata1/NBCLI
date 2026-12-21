import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { parse } from 'yaml';
import {
  HOOK_PROFILE_BY_GOVERNANCE,
  type AnchorCollection,
  type AnchorRule,
  type GovernanceConfig,
  type HookProfile,
  type PermissionConfig,
} from '../types/config';
import { loadAnchorsFromFile, normalizeAnchorCollection } from '../anchors/loader';

export interface EffectivePolicy {
  root: string;
  config?: GovernanceConfig;
  profile: HookProfile;
  anchors: AnchorCollection;
  disabledHooks: string[];
}

export interface LoadEffectivePolicyOptions {
  /** Built-in anchor library (typically from `@nsb/anchors` `getBuiltInAnchors()`). */
  builtInAnchors?: AnchorCollection;
  /** Optional CLI/tool hook profile override (`minimal` | `standard` | `strict`). */
  profileOverride?: string;
}

const PATH_TOOLS = new Set(['write', 'read', 'edit', 'create', 'append', 'delete']);

/**
 * Convert a permission glob into a regex body. Escapes regex metachars, then collapses runs of `*`
 * into a single bounded wildcard so `**` cannot create adjacent quantifiers (ReDoS-safe).
 */
function globToRegexBody(pat: string): string {
  return pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/(?:\\\*)+/g, '[^\\n]*');
}

/**
 * Compile user-declared `permissions.deny` and `permissions.destructive_gates` into enforced anchors.
 * Path-style denials (`Write(...)`, `Edit(...)`, `Read(...)`, or path-like globs) compile to
 * segment-anchored `target: 'path'` rules (`surface: 'any_file'`). Command/destructive denials
 * compile to `target: 'content'` rules scoped to `surface: 'bash_or_exec'` so live Bash calls and
 * executable/script files are blocked without self-blocking Markdown docs like `CLAUDE.md`.
 */
export function compilePermissionAnchors(perm?: PermissionConfig): AnchorCollection {
  if (!perm) return {};
  const rules: AnchorRule[] = [];
  const add = (entry: string, kind: 'deny' | 'destructive') => {
    const wrapped = entry.match(/^(\w+)\((.+)\)$/);
    const tool = wrapped?.[1]?.toLowerCase();
    const pat = (wrapped ? wrapped[2] : entry).trim();
    if (!pat) return;
    const body = globToRegexBody(pat);
    const pathStyle =
      kind === 'deny' &&
      (PATH_TOOLS.has(tool ?? '') || (!tool && /[/.]/.test(pat) && !/\s/.test(pat)));
    rules.push(
      pathStyle
        ? {
            id: `perm_${kind}_${rules.length}`,
            patterns: [`regex:(^|/)${body}$`],
            adjustment: -1,
            reason: `user permission ${kind}: ${entry}`,
            target: 'path',
            surface: 'any_file',
            enforce: true,
          }
        : {
            id: `perm_${kind}_${rules.length}`,
            patterns: [`regex:${body}`],
            adjustment: -1,
            reason: `user permission ${kind}: ${entry}`,
            target: 'content',
            surface: 'bash_or_exec',
            enforce: true,
          },
    );
  };
  (perm.deny ?? []).forEach((e) => add(e, 'deny'));
  (perm.destructive_gates ?? []).forEach((e) => add(e, 'destructive'));
  return rules.length ? { permissions: rules } : {};
}

function mergeAnchorOverrides(base: AnchorCollection, extra: AnchorCollection): AnchorCollection {
  const merged: AnchorCollection = {};
  for (const [category, rules] of Object.entries(base)) {
    merged[category] = rules.map((r) => ({ ...r, patterns: [...r.patterns] }));
  }

  for (const [category, customRules] of Object.entries(extra)) {
    if (!merged[category]) merged[category] = [];
    for (const customRule of customRules) {
      let didOverride = false;
      for (const cat of Object.keys(merged)) {
        const idx = merged[cat].findIndex((r) => r.id === customRule.id);
        if (idx !== -1) {
          merged[cat][idx] = { ...customRule, patterns: [...customRule.patterns] };
          didOverride = true;
          break;
        }
      }
      if (!didOverride) {
        merged[category].push({ ...customRule, patterns: [...customRule.patterns] });
      }
    }
  }
  return merged;
}

export function readGovernanceConfig(root: string): GovernanceConfig | undefined {
  const file = path.resolve(root, '.mbf', 'mbf-governance.yaml');
  if (!existsSync(file)) return undefined;
  try {
    const parsed = parse(readFileSync(file, 'utf-8'));
    return parsed && typeof parsed === 'object' ? (parsed as GovernanceConfig) : undefined;
  } catch {
    return undefined;
  }
}

export function resolveEffectiveProfile(config?: GovernanceConfig, override?: string): HookProfile {
  if (override === 'minimal' || override === 'standard' || override === 'strict') return override;
  if (config?.hooks?.profile) return config.hooks.profile;
  if (config?.governance?.profile) return HOOK_PROFILE_BY_GOVERNANCE[config.governance.profile];
  return 'standard';
}

/**
 * Single canonical policy loader shared by `nsb check`, `nsb eval`, `nsb policy export`,
 * and `nsb-mcp` (`evaluate_change`, `verify_autonomy`, `list_anchors`).
 *
 * Precedence order:
 * 1. Built-in anchors (supplied via `options.builtInAnchors`, or `.mbf/anchors.yaml` fallback)
 * 2. `.mbf/custom-anchors.yaml` (normalized, preserving `enforce` & `surface`)
 * 3. Inline `anchors` declared in `.mbf/mbf-governance.yaml` (normalized)
 * 4. Compiled `permissions.deny` and `permissions.destructive_gates` from `.mbf/mbf-governance.yaml`
 */
export function loadEffectivePolicy(
  root: string,
  options: LoadEffectivePolicyOptions = {},
): EffectivePolicy {
  const resolvedRoot = path.resolve(root);
  const config = readGovernanceConfig(resolvedRoot);
  const profile = resolveEffectiveProfile(config, options.profileOverride);

  let anchors: AnchorCollection = {};
  if (options.builtInAnchors) {
    anchors = mergeAnchorOverrides({}, options.builtInAnchors);
  } else {
    const anchorsFile = path.resolve(resolvedRoot, '.mbf', 'anchors.yaml');
    if (existsSync(anchorsFile)) {
      try {
        anchors = loadAnchorsFromFile(anchorsFile);
      } catch {
        anchors = {};
      }
    }
  }

  const customPath = path.resolve(resolvedRoot, '.mbf', 'custom-anchors.yaml');
  if (existsSync(customPath)) {
    try {
      const custom = loadAnchorsFromFile(customPath);
      anchors = mergeAnchorOverrides(anchors, custom);
    } catch {
      /* ignore malformed custom anchors file */
    }
  }

  if (config?.anchors && typeof config.anchors === 'object') {
    const inlineAnchors = normalizeAnchorCollection(config.anchors);
    anchors = mergeAnchorOverrides(anchors, inlineAnchors);
  }

  const permAnchors = compilePermissionAnchors(config?.permissions);
  if (Object.keys(permAnchors).length > 0) {
    anchors = mergeAnchorOverrides(anchors, permAnchors);
  }

  const disabledHooks = Array.isArray(config?.hooks?.disabled)
    ? config.hooks.disabled.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];

  return {
    root: resolvedRoot,
    config,
    profile,
    anchors,
    disabledHooks,
  };
}
