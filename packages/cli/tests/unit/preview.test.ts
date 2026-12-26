import { describe, expect, it } from 'vitest';
import { tmpdir } from 'os';
import path from 'path';
import type { GovernanceConfig } from '@nsb/core';
import { buildReport, gatherPreview } from '../../src/utils/preview';
import { getGenerator } from '../../src/generators/registry';
import { getPlannedWrites, isDryRun, setDryRun, writeFileSafe } from '../../src/utils/files';

const config: GovernanceConfig = {
  version: '1.0',
  governance: { profile: 'starter' },
  confidence: {
    factors: {},
    thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 },
  },
};

const ROOT = path.join(tmpdir(), 'nbcli-preview-does-not-exist');

describe('buildReport verdict', () => {
  it('blocks when no tools are selected', () => {
    const r = buildReport({ root: ROOT, config, tools: [], force: false, planned: [] });
    expect(r.verdict).toBe('blocked');
    expect(r.blockers).toHaveLength(1);
    expect(r.blockers[0]).toContain('tools.enabled');
  });

  it('warns on collisions without --force', () => {
    const r = buildReport({
      root: ROOT,
      config,
      tools: ['claude'],
      force: false,
      planned: [{ path: '/x/CLAUDE.md', bytes: 10, existed: true }],
    });
    expect(r.verdict).toBe('warning');
    expect(r.collisions).toHaveLength(1);
  });

  it('is ready on a clean plan', () => {
    const r = buildReport({
      root: ROOT,
      config,
      tools: ['claude'],
      force: false,
      planned: [{ path: '/x/CLAUDE.md', bytes: 10, existed: false }],
    });
    expect(r.verdict).toBe('ready');
  });
});

describe('gatherPreview dry run', () => {
  const options = { root: ROOT, config, tools: ['claude', 'cursor'], anchors: {}, force: true };

  it('propagates a renderer failure and discards partial planned writes', () => {
    const cursor = getGenerator('cursor')!;
    const render = cursor.render;
    const before = getPlannedWrites();
    try {
      cursor.render = () => {
        throw new Error('renderer failed');
      };
      expect(() => gatherPreview(options)).toThrow('renderer failed');
      expect(isDryRun()).toBe(false);
      expect(getPlannedWrites()).toEqual(before);
    } finally {
      cursor.render = render;
    }
  });

  it('restores a surrounding dry run on success and on failure', () => {
    setDryRun(true);
    try {
      writeFileSafe(ROOT + '/existing-plan.txt', 'outer');
      const outer = getPlannedWrites();
      expect(gatherPreview(options).planned).toHaveLength(2);
      expect(isDryRun()).toBe(true);
      expect(getPlannedWrites()).toEqual(outer);
      expect(() => gatherPreview({ ...options, tools: ['claude', 'unknown'] })).toThrow();
      expect(isDryRun()).toBe(true);
      expect(getPlannedWrites()).toEqual(outer);
    } finally {
      setDryRun(false);
    }
  });
});
