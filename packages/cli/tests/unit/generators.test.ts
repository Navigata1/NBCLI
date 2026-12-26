import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateClaudeMd } from '../../src/generators/claude-md';
import type { AnchorCollection, GovernanceConfig } from '@nsb/core';

const config: GovernanceConfig = {
  version: '1.0',
  governance: { profile: 'starter' },
  confidence: {
    factors: {
      clarity: { weight: 0.5, description: 'Clarity' },
      certainty: { weight: 0.5, description: 'Certainty' },
    },
    thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 },
  },
};

const anchors: AnchorCollection = {
  security: [
    {
      id: 'auth',
      patterns: ['/auth/'],
      adjustment: -0.3,
      reason: 'Auth',
      target: 'path',
    },
  ],
};

describe('generateClaudeMd', () => {
  it('includes confidence thresholds, concrete anchor triggers, and verified NBB Mini-Router', () => {
    const output = generateClaudeMd(config, anchors);
    expect(output).toContain('Thresholds');
    expect(output).toContain('Anchors loaded');
    // Concrete active trigger summary (not just category counts)
    expect(output).toContain('auth [path, advisory, -0.30]: /auth/');
    // Verified NBB Mini-Router (with payments fixed to MBF Category 51, not 49)
    expect(output).toContain('## NBB Mini-Router');
    expect(output).toContain('add payments | MBF Category 51');
    expect(output).not.toContain('MBF Category 49');
  });
});

describe('BRIDGE quick decisions', () => {
  const read = (name: string) => readFileSync(resolve(__dirname, '../../../..', name), 'utf8');
  const bridge = read('BRIDGE.md');
  const mini = read('vendor/nbb/bootstrap/NBB_CORE.md');
  const generated = generateClaudeMd(config, anchors);
  // Only the local BRIDGE names v2.0. Check its headings against that edition.
  // Revisit agreement with the pinned current mini-router if either taxonomy changes.
  const catalog = read('superseded/master-build-framework-v2.0/MASTER_BUILD_FRAMEWORK_v2.0.md');

  function category(source: string, label: string) {
    const rows = source.split(/\r?\n/).filter((line) => line.includes(label));
    expect(rows, label).toHaveLength(1);
    const ids = [...rows[0].matchAll(/MBF Category (\d+[A-Z]*)\b/g)];
    expect(ids, label).toHaveLength(1);
    return ids[0][1];
  }

  it.each([
    ['add payments', 'How do I add payments?', 'Payments & Billing'],
    ['add authentication', 'How do I add authentication?', 'Authentication & Identity'],
    ['add authentication', 'What auth provider?', 'Authentication & Identity'],
    ['build RAG', 'How do I build RAG?', 'Agentic RAG Systems'],
  ])('resolves %s through "%s" to %s', (intent, question, title) => {
    const rows = catalog
      .split(/\r?\n/)
      .filter((line) => /^\d+\. \*\*/.test(line) && line.includes('**' + title + '**'));
    expect(rows).toHaveLength(1);
    const expected = rows[0].split('.')[0];
    expect(category(bridge, '"' + question + '"')).toBe(expected);
    for (const source of [mini, generated]) {
      expect(category(source, '| ' + intent + ' |')).toBe(expected);
    }
  });
});
