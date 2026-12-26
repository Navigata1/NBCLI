import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadEffectivePolicy } from '../src';

const project = {
  version: '1.0',
  governance: { profile: 'professional' },
  confidence: { factors: {}, thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 } },
  permissions: { deny: ['Write(notes.txt)'] },
};

describe('project policy revision', () => {
  let dir: string;
  let config: string;
  let custom: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nbcli-revision-'));
    config = path.join(dir, '.mbf', 'mbf-governance.yaml');
    custom = path.join(dir, '.mbf', 'custom-anchors.yaml');
    mkdirSync(path.dirname(config));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('distinguishes standalone and policy-only checks from a complete project', () => {
    expect(loadEffectivePolicy(dir).policyRevision).toBeUndefined();
    expect(() => loadEffectivePolicy(dir, { requireProjectPolicy: true })).toThrow(
      'unavailable_policy',
    );
    writeFileSync(config, JSON.stringify({ ...project, confidence: undefined }));
    expect(loadEffectivePolicy(dir).anchors.permissions).toHaveLength(1);
    expect(loadEffectivePolicy(dir).policyRevision).toBeUndefined();
    expect(() => loadEffectivePolicy(dir, { requireProjectPolicy: true })).toThrow(
      'invalid_policy',
    );
  });

  it('pins source bytes, effective profile and built-in anchors', () => {
    writeFileSync(config, JSON.stringify(project));
    writeFileSync(custom, '# Add custom anchors here\n');
    const { policyRevision } = loadEffectivePolicy(dir, {
      requireProjectPolicy: true,
    });
    expect(policyRevision).toMatch(/^[a-f0-9]{64}$/);
    const pin = { expectedPolicyRevision: policyRevision };
    expect(loadEffectivePolicy(dir, pin).policyRevision).toBe(policyRevision);
    expect(() => loadEffectivePolicy(dir, { ...pin, profileOverride: 'strict' })).toThrow(
      'policy_revision_mismatch',
    );
    const rule = { id: 'x', patterns: ['x'], reason: 'review', adjustment: -0.2 };
    expect(() =>
      loadEffectivePolicy(dir, { ...pin, builtInAnchors: { security: [rule] } }),
    ).toThrow('policy_revision_mismatch');
    writeFileSync(custom, '# comment changed\n');
    expect(() => loadEffectivePolicy(dir, pin)).toThrow('policy_revision_mismatch');
  });

  it('keeps the instruction preview snapshot separate from inline rules and compiled permissions', () => {
    const rule = { id: 'review', patterns: ['base'], reason: 'review', adjustment: -0.2 };
    const builtInAnchors = { security: [rule] };
    writeFileSync(custom, JSON.stringify({ security: [{ ...rule, patterns: ['custom'] }] }));
    writeFileSync(
      config,
      JSON.stringify({
        ...project,
        anchors: { security: [{ ...rule, patterns: ['inline'] }] },
      }),
    );
    const { instructionAnchors, anchors } = loadEffectivePolicy(dir, {
      builtInAnchors,
      requireProjectPolicy: true,
    });
    expect(instructionAnchors.security[0].patterns).toEqual(['custom']);
    expect(instructionAnchors.permissions).toBeUndefined();
    expect(anchors.security[0].patterns).toEqual(['inline']);
    expect(anchors.permissions).toHaveLength(1);
    expect(builtInAnchors.security[0].patterns).toEqual(['base']);
  });

  it('distinguishes unreadable sources from missing optional custom anchors', () => {
    writeFileSync(config, JSON.stringify(project));
    expect(loadEffectivePolicy(dir, { requireProjectPolicy: true }).policyRevision).toBeTruthy();
    mkdirSync(custom);
    expect(() => loadEffectivePolicy(dir)).toThrow('unavailable_policy');
  });

  it('does not offer an unusable pin for legacy custom-rule shorthand', () => {
    writeFileSync(config, JSON.stringify(project));
    writeFileSync(custom, 'extra: [{ name: example, pattern: marker }]');
    const policy = loadEffectivePolicy(dir);
    expect(policy.anchors.extra[0]).toMatchObject({
      id: 'example',
      patterns: ['marker'],
      adjustment: 0,
      reason: 'Anchor triggered',
    });
    expect(policy.policyRevision).toBeUndefined();
    expect(() => loadEffectivePolicy(dir, { requireProjectPolicy: true })).toThrow(
      'invalid_policy',
    );
  });

  it('rejects malformed shorthand and explicit fields without coercing them to defaults', () => {
    for (const entry of ['name: 1', 'adjustment: "0"', 'enforce: "true"', 'unrecognized: true']) {
      writeFileSync(custom, `extra: [{ pattern: example, ${entry} }]`);
      expect(() => loadEffectivePolicy(dir)).toThrow(/^invalid_policy$/);
    }
  });

  it('rejects invalid configuration, permissions and custom rules without leaking source text', () => {
    for (const invalid of [
      '[',
      '[]',
      '',
      'foo: secret_value',
      '!private-sentinel ' + JSON.stringify(project),
      JSON.stringify({ ...project, permissions: { deny: 'broken' } }),
      JSON.stringify({ ...project, permissions: { deny: ['  '] } }),
    ]) {
      writeFileSync(config, invalid);
      expect(() => loadEffectivePolicy(dir)).toThrow(/^invalid_policy$/);
    }
    writeFileSync(config, JSON.stringify(project));
    for (const invalid of [
      'custom: [',
      'custom: bad',
      'custom: !private-sentinel []',
      'custom: [null]',
      'custom: [{ enforce: false }]',
      'custom: [{ id: a, patterns: ["regex:["], adjustment: -1, reason: invalid }]',
      'custom: [{ id: a, patterns: [x], adjustment: -1, reason: invalid, enforce: "yes" }]',
    ]) {
      writeFileSync(custom, invalid);
      expect(() => loadEffectivePolicy(dir, { requireProjectPolicy: true })).toThrow(
        /^invalid_policy$/,
      );
    }
  });
});
