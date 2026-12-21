import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import type { AnchorCollection, GovernanceConfig } from '@nsb/core';
import { ALL_TOOLS, TOOL_GENERATORS, getGenerator } from '../../src/generators/registry';
import { checkToolOutputs } from '../../src/commands/doctor';
import { generateToolFiles } from '../../src/utils/generate';

const config: GovernanceConfig = {
  version: '1.0',
  governance: { profile: 'professional' },
  confidence: { factors: { c: { weight: 1 } }, thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 } },
};
const anchors: AnchorCollection = {};

const ALL = ['claude', 'cursor', 'codex', 'grok', 'skill', 'windsurf', 'cline', 'gemini', 'copilot', 'aider', 'junie'];

describe('portability adapters', () => {
  it('registry exposes every adapter with an output path', () => {
    for (const tool of ALL) {
      expect(ALL_TOOLS).toContain(tool);
      expect(getGenerator(tool)?.relPath).toBeTruthy();
    }
  });

  it('every adapter renders from the shared instruction body', () => {
    for (const generator of TOOL_GENERATORS) {
      const out = generator.render(config, anchors);
      expect(out).toContain('Thresholds');
      expect(out).toContain('Anchors loaded');
    }
  });

  it('adapters target their documented file conventions', () => {
    expect(getGenerator('gemini')?.relPath).toBe('GEMINI.md');
    expect(getGenerator('copilot')?.relPath).toContain('copilot-instructions.md');
    expect(getGenerator('windsurf')?.relPath).toContain('.windsurf');
    expect(getGenerator('cline')?.relPath).toContain('.clinerules');
    expect(getGenerator('aider')?.relPath).toBe('CONVENTIONS.md');
    expect(getGenerator('junie')?.relPath).toContain('.junie');
  });

  it('grok and codex both target AGENTS.md (Grok reads it natively — no GROK.md)', () => {
    expect(getGenerator('grok')?.relPath).toBe('AGENTS.md');
    expect(getGenerator('codex')?.relPath).toBe('AGENTS.md');
  });

  it('doctor checkToolOutputs covers all 11 adapters (de-duping AGENTS.md -> 10 unique targets)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nbcli-doctor-'));
    try {
      const before = checkToolOutputs(dir, ALL_TOOLS);
      expect(before.results).toHaveLength(10);
      expect(before.results.every((r) => r.status === 'warn')).toBe(true);
      expect(before.results.some((r) => r.name.includes('north-star-build'))).toBe(true);
      expect(before.results.some((r) => r.name === 'GEMINI.md')).toBe(true);
      expect(before.results.some((r) => r.name.includes('copilot-instructions.md'))).toBe(true);
      expect(before.results.some((r) => r.name === 'CONVENTIONS.md')).toBe(true);
      expect(before.results.some((r) => r.name.includes('.junie'))).toBe(true);

      generateToolFiles(dir, config, anchors, ALL_TOOLS, true);
      const after = checkToolOutputs(dir, ALL_TOOLS);
      expect(after.results).toHaveLength(10);
      expect(after.results.every((r) => r.status === 'pass')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
