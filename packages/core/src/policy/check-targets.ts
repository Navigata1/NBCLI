import { validateAnchorCollection } from '@nsb/schema';
import type { EnforcementResult } from '../enforce';
import type { AnchorCollection, HookProfile } from '../types/config';
import { validateAnchorPatterns, type AnchorMatchTarget } from '../anchors/matcher';
import type { PolicyErrorCode } from './load-effective-policy';

export function isChangeTarget(value: unknown): value is AnchorMatchTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { path, content, kind } = value as Partial<AnchorMatchTarget>;
  if (typeof path !== 'string' || !path.trim() || path.includes('\0')) return false;
  if (content !== undefined && typeof content !== 'string') return false;
  if (kind === 'bash') return Boolean(content?.trim());
  return kind === undefined || kind === 'file';
}

/** Validate an explicit replacement library before it can affect a decision. */
export function isAnchorOverride(value: unknown): value is AnchorCollection {
  if (!validateAnchorCollection(value).valid) return false;
  const anchors = value as AnchorCollection;
  if (Object.keys(anchors).some((name) => Object.hasOwn(Object.prototype, name))) return false;
  try {
    validateAnchorPatterns(anchors);
    return true;
  } catch {
    return false;
  }
}

export type CheckErrorCode = PolicyErrorCode | 'invalid_targets' | 'hook_disabled';

/** A diagnostic decision, without echoing untrusted payloads or partial policy details. */
export function blockedCheck(
  error: CheckErrorCode,
  profile: HookProfile,
): EnforcementResult & {
  error: CheckErrorCode;
  profile: HookProfile;
} {
  return {
    verdict: 'block',
    error,
    profile,
    matches: [],
    enforceMatches: [],
    reasons: [error],
    totalAdjustment: 0,
    enforceAdjustment: 0,
  };
}
