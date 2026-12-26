import { createHash } from 'crypto';
import { lstatSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { parseDocument } from 'yaml';
import { validateAnchorCollection, validateGovernanceConfig } from '@nsb/schema';
import {
  HOOK_PROFILE_BY_GOVERNANCE,
  type AnchorCollection,
  type AnchorRule,
  type GovernanceConfig,
  type HookProfile,
  type PermissionConfig,
} from '../types/config';
import { normalizeAnchorCollection, normalizeRule } from '../anchors/loader';
import { validateAnchorPatterns } from '../anchors/matcher';

export interface EffectivePolicy {
  root: string;
  config?: GovernanceConfig;
  profile: HookProfile;
  anchors: AnchorCollection;
  disabledHooks: string[];
  /** The project policy used for this check. Absent in standalone mode. */
  policyRevision?: string;
  /**
   * Rendering contract for instruction previews. Use the built-ins and custom
   * overrides from this exact load. Inline rules and compiled permissions belong
   * only to the enforcement library in `anchors`.
   */
  instructionAnchors: AnchorCollection;
}

export interface LoadEffectivePolicyOptions {
  /** Built-in anchor library (typically from `@nsb/anchors` `getBuiltInAnchors()`). */
  builtInAnchors?: AnchorCollection;
  /** Optional CLI/tool hook profile override (`minimal` | `standard` | `strict`). */
  profileOverride?: string;
  /** Refuse the standalone built-in fallback and require a complete project config. */
  requireProjectPolicy?: boolean;
  /** Also implies requireProjectPolicy. */
  expectedPolicyRevision?: string;
}

export type PolicyErrorCode = 'unavailable_policy' | 'invalid_policy' | 'policy_revision_mismatch';

/** Never include raw YAML or parser diagnostics in a decision or ledger entry. */
export class PolicyLoadError extends Error {
  constructor(readonly code: PolicyErrorCode) {
    super(code);
  }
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

function readSource(root: string, name: string): Buffer | undefined {
  const file = path.resolve(root, '.mbf', name);
  try {
    // A broken symlink or an unreadable file is not an absent, optional override.
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) return undefined;
    if (!(entry.isSymbolicLink() ? statSync(file) : entry).isFile()) {
      throw new PolicyLoadError('unavailable_policy');
    }
    return readFileSync(file);
  } catch {
    throw new PolicyLoadError('unavailable_policy');
  }
}

function parsePolicyDocument(text: string) {
  // parse() emits source excerpts to stderr and can continue after an unresolved tag.
  const document = parseDocument(text, { logLevel: 'error' });
  if (document.errors.length || document.warnings.length)
    throw new PolicyLoadError('invalid_policy');
  return document.toJS();
}

function parseConfig(source: Buffer, requireComplete: boolean): GovernanceConfig {
  const config = parsePolicyDocument(source.toString('utf8'));
  const validation = validateGovernanceConfig(config);
  // Older policy-only checks accept a profile + permissions without SSAP factors.
  const missingConfidenceOnly =
    !requireComplete &&
    validation.errors.every(
      (e) =>
        e.instancePath === '' &&
        e.keyword === 'required' &&
        e.params.missingProperty === 'confidence',
    );
  if (!validation.valid && !missingConfidenceOnly) throw new PolicyLoadError('invalid_policy');
  for (const entry of [
    ...(config.permissions?.deny ?? []),
    ...(config.permissions?.destructive_gates ?? []),
  ]) {
    if (!entry.trim() || /^\w+\(\s*\)$/.test(entry.trim()))
      throw new PolicyLoadError('invalid_policy');
  }
  return config as GovernanceConfig;
}

function parseAnchors(source: Buffer | undefined, requireComplete: boolean) {
  const text = source?.toString('utf8') ?? '';
  // `nsb init` creates a comment-only custom-anchors.yaml.
  if (text.split('\n').every((line) => !line.trim() || line.trimStart().startsWith('#'))) {
    return { rules: {}, complete: true };
  }
  const parsed = parsePolicyDocument(text);
  const groups = Array.isArray(parsed) ? { custom: parsed } : parsed;
  if (!groups || typeof groups !== 'object') throw new PolicyLoadError('invalid_policy');
  const complete = validateAnchorCollection(groups).valid;
  if (requireComplete && !complete) throw new PolicyLoadError('invalid_policy');
  for (const [category, rules] of Object.entries(groups)) {
    if (!Array.isArray(rules) || Object.hasOwn(Object.prototype, category)) {
      throw new PolicyLoadError('invalid_policy');
    }
    if (complete) continue;
    // Use the loader's shorthand defaults, but validate explicit fields before coercion.
    groups[category] = rules.map(({ name, pattern, ...rule }) => {
      if (
        (name !== undefined && typeof name !== 'string') ||
        (pattern !== undefined && typeof pattern !== 'string')
      ) {
        throw new PolicyLoadError('invalid_policy');
      }
      return { ...normalizeRule({ name, pattern }), ...rule };
    });
  }
  if (!complete && !validateAnchorCollection(groups).valid)
    throw new PolicyLoadError('invalid_policy');
  return { rules: normalizeAnchorCollection(groups), complete };
}

export function readGovernanceConfig(root: string): GovernanceConfig | undefined {
  try {
    const source = readSource(root, 'mbf-governance.yaml');
    return source && parseConfig(source, false);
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
  const pin = options.expectedPolicyRevision;
  if (pin !== undefined && (typeof pin !== 'string' || !/^[0-9a-f]{64}$/.test(pin))) {
    throw new PolicyLoadError('invalid_policy');
  }
  const resolvedRoot = path.resolve(root);
  const required = options.requireProjectPolicy === true || pin !== undefined;
  const governance = readSource(resolvedRoot, 'mbf-governance.yaml');
  if (required && !governance) throw new PolicyLoadError('unavailable_policy');
  const custom = readSource(resolvedRoot, 'custom-anchors.yaml');
  try {
    const config = governance && parseConfig(governance, required);
    const profile = resolveEffectiveProfile(config, options.profileOverride);
    if (options.profileOverride !== undefined && profile !== options.profileOverride) {
      throw new PolicyLoadError('invalid_policy');
    }
    const base = options.builtInAnchors
      ? { rules: options.builtInAnchors, complete: true }
      : parseAnchors(readSource(resolvedRoot, 'anchors.yaml'), required);
    const overrides = parseAnchors(custom, required);
    const instructionAnchors = mergeAnchorOverrides(base.rules, overrides.rules);
    const inline = normalizeAnchorCollection(config?.anchors);
    const anchors = mergeAnchorOverrides(
      mergeAnchorOverrides(instructionAnchors, inline),
      compilePermissionAnchors(config?.permissions),
    );
    validateAnchorPatterns(anchors);

    // Hash the very same bytes we parsed, plus the effective library and profile.
    // A profile override or built-in rule change invalidates a previously approved revision.
    const policyRevision =
      governance && config?.confidence && base.complete && overrides.complete
        ? createHash('sha256')
            .update(JSON.stringify(['nsb-policy-v1', governance, custom ?? null, profile, anchors]))
            .digest('hex')
        : undefined;
    if (pin !== undefined && policyRevision !== pin) {
      throw new PolicyLoadError('policy_revision_mismatch');
    }
    return {
      root: resolvedRoot,
      config,
      profile,
      anchors,
      instructionAnchors,
      policyRevision,
      disabledHooks: config?.hooks?.disabled ?? [],
    };
  } catch (error) {
    if (error instanceof PolicyLoadError) throw error;
    throw new PolicyLoadError('invalid_policy');
  }
}
