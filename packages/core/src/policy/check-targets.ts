import type { EnforcementResult } from '../enforce';
import type { HookProfile } from '../types/config';
import type { AnchorMatchTarget } from '../anchors/matcher';
import type { PolicyErrorCode } from './load-effective-policy';

export function isChangeTarget(value: unknown): value is AnchorMatchTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { path, content, kind } = value as Partial<AnchorMatchTarget>;
  if (typeof path !== 'string' || !path.trim() || path.includes('\0')) return false;
  if (content !== undefined && typeof content !== 'string') return false;
  if (kind === 'bash') return Boolean(content?.trim());
  return kind === undefined || kind === 'file';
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
