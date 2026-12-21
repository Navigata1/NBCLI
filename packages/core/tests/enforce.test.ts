import { describe, expect, it } from 'vitest';
import type { AnchorMatch } from '../src/types/assessment';
import { evaluateChange } from '../src/enforce';

const secEnforce = (adjustment = -0.4): AnchorMatch => ({
  id: 'env_files',
  reason: 'Environment files contain sensitive configuration',
  adjustment,
  pattern: '.env',
  target: 'path',
  source: 'security',
  enforce: true,
});

const infraEnforce = (adjustment = -0.2): AnchorMatch => ({
  id: 'ci_cd_changes',
  reason: 'CI/CD changes impact release safety',
  adjustment,
  pattern: 'ci.yml',
  target: 'path',
  source: 'infrastructure',
  enforce: true,
});

const advisory = (): AnchorMatch => ({
  id: 'data_exports',
  reason: 'Bulk data export',
  adjustment: -0.2,
  pattern: 'pg_dump',
  target: 'content',
  source: 'data',
  // no enforce -> advisory only
});

describe('evaluateChange', () => {
  it('allows when nothing matches', () => {
    expect(evaluateChange([], 'strict').verdict).toBe('allow');
  });

  it('strict blocks on any ENFORCED match', () => {
    expect(evaluateChange([secEnforce()], 'strict').verdict).toBe('block');
  });

  it('strict only WARNS on advisory-only matches (no false-positive block)', () => {
    expect(evaluateChange([advisory()], 'strict').verdict).toBe('warn');
  });

  it('minimal only warns, even on an enforced match', () => {
    expect(evaluateChange([secEnforce()], 'minimal').verdict).toBe('warn');
  });

  it('standard blocks on an enforced security match', () => {
    expect(evaluateChange([secEnforce(-0.2)], 'standard').verdict).toBe('block');
  });

  it('standard warns on advisory-only matches', () => {
    expect(evaluateChange([advisory()], 'standard').verdict).toBe('warn');
  });

  it('standard blocks when enforced (non-security) total reaches the threshold', () => {
    expect(evaluateChange([infraEnforce(-0.2), infraEnforce(-0.2)], 'standard').verdict).toBe('block');
  });

  it('standard warns on a single low-risk enforced non-security match', () => {
    expect(evaluateChange([infraEnforce(-0.2)], 'standard').verdict).toBe('warn');
  });

  it('reports enforced tag, reasons, and totals', () => {
    const result = evaluateChange([secEnforce(-0.3), advisory()], 'strict');
    expect(result.totalAdjustment).toBeCloseTo(-0.5);
    expect(result.enforceAdjustment).toBeCloseTo(-0.3);
    expect(result.reasons.join('\n')).toContain('(enforced)');
  });

  it('blocks control_plane enforced matches under standard and strict', () => {
    const cp: AnchorMatch = {
      id: 'control_plane_mbf',
      reason: 'Control plane',
      adjustment: -0.2,
      pattern: '.mbf',
      target: 'path',
      source: 'control_plane',
      surface: 'control_plane',
      enforce: true,
    };
    expect(evaluateChange([cp], 'standard').verdict).toBe('block');
    expect(evaluateChange([cp], 'strict').verdict).toBe('block');
  });

  it('honors hooks.disabled for rule IDs and categories but never disables control_plane', () => {
    const cp: AnchorMatch = {
      id: 'control_plane_mbf',
      reason: 'Control plane',
      adjustment: -1,
      pattern: '.mbf',
      target: 'path',
      source: 'control_plane',
      surface: 'control_plane',
      enforce: true,
    };
    const res = evaluateChange([infraEnforce(-0.5)], 'strict', { disabledHooks: ['ci_cd_changes'] });
    expect(res.verdict).toBe('allow');
    expect(res.suppressedMatches).toHaveLength(1);

    const cpRes = evaluateChange([cp], 'strict', { disabledHooks: ['control_plane_mbf', 'control_plane'] });
    expect(cpRes.verdict).toBe('block');
    expect(cpRes.enforceMatches).toHaveLength(1);
  });

  it('enforces autonomy default_level, domain caps (L2-L4), and blocking escalation_paths', () => {
    // Financial domain cap is L2 -> default_level 3 exceeds cap and blocks under standard
    const fin = evaluateChange([], 'standard', {
      autonomy: { default_level: 3 },
      targetPaths: ['src/payments/checkout.ts'],
    });
    expect(fin.verdict).toBe('block');
    expect(fin.autonomy?.effectiveLevel).toBe(2);
    expect(fin.autonomy?.appliedCaps[0]?.domain).toBe('financial');

    // prod_deploy cap is L3 -> default_level 4 with enforced deploy match blocks under standard
    const deploy = evaluateChange([infraEnforce(-0.2)], 'standard', {
      autonomy: { default_level: 4 },
    });
    expect(deploy.verdict).toBe('block');
    expect(deploy.autonomy?.effectiveLevel).toBe(3);

    // Blocking escalation path: confidence < 0.30 -> require_human_approval
    const lowConf = evaluateChange([], 'standard', {
      autonomy: {
        default_level: 3,
        escalation_paths: [{ condition: 'confidence < 0.30', action: 'require_human_approval' }],
      },
      confidenceScore: 0.2,
    });
    expect(lowConf.verdict).toBe('block');
    expect(lowConf.autonomy?.triggeredEscalations[0]?.blocking).toBe(true);

    // Non-blocking escalation path (explain_and_confirm) keeps advisory match at warn
    const nonBlocking = evaluateChange([advisory()], 'strict', {
      autonomy: {
        default_level: 3,
        escalation_paths: [{ condition: 'anchor_triggered', action: 'explain_and_confirm' }],
      },
    });
    expect(nonBlocking.verdict).toBe('warn');
  });
});
