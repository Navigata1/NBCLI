import type {
  AnchorMatch,
  AutonomyConfig,
  AutonomyDomain,
  AutonomyEvaluation,
  ConfidenceLevel,
  ConfidenceThresholds,
} from '@nsb/core';
import {
  evaluateAutonomyPolicy,
  loadEffectivePolicy,
  resolveConfidenceLevel,
} from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';

export const resolveLevel = (score: number, thresholds: ConfidenceThresholds): ConfidenceLevel =>
  resolveConfidenceLevel(score, thresholds);

export interface VerifyAutonomyOptions {
  autonomy?: AutonomyConfig;
  domain?: AutonomyDomain;
  requestedLevel?: number;
  matches?: AnchorMatch[];
  targetPaths?: string[];
  root?: string;
}

export interface VerifyAutonomyResult {
  level: ConfidenceLevel;
  allow: boolean;
  autonomy: AutonomyEvaluation;
}

const DEFAULT_THRESHOLDS: ConfidenceThresholds = {
  high: 0.8,
  medium: 0.5,
  low: 0.3,
  uncertain: 0,
};

/** Throws PolicyLoadError when workspace defaults cannot be resolved. Transports must refuse the request. */
export const verifyAutonomy = (
  score: number,
  thresholds?: ConfidenceThresholds,
  options: VerifyAutonomyOptions = {},
): VerifyAutonomyResult => {
  const workspacePolicy =
    !thresholds || !options.autonomy
      ? loadEffectivePolicy(options.root ?? process.cwd(), { builtInAnchors: getBuiltInAnchors() })
      : undefined;
  const resolvedThresholds = thresholds ?? workspacePolicy?.config?.confidence?.thresholds ?? DEFAULT_THRESHOLDS;
  const resolvedAutonomy = options.autonomy ?? workspacePolicy?.config?.autonomy;

  const level = resolveConfidenceLevel(score, resolvedThresholds);
  const autonomy = evaluateAutonomyPolicy({
    autonomy: resolvedAutonomy,
    requestedLevel: options.requestedLevel,
    domain: options.domain,
    matches: options.matches,
    targetPaths: options.targetPaths,
    confidenceScore: score,
  });

  const confidenceAllows = level === 'high' || level === 'medium';
  const allow = confidenceAllows && !autonomy.requiresHumanApproval;
  return { level, allow, autonomy };
};
