import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import type { GovernanceConfig } from '@nsb/core';
import { TOOL_GENERATORS } from '../../src/generators/registry';

const config: GovernanceConfig = {
  version: '1.0',
  governance: { profile: 'starter' },
  confidence: {
    factors: { clarity: { weight: 1 } },
    thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 },
  },
};

// Compare the complete table, including lists, ranges and qualifications.
// NBCLI uses ASCII punctuation for the em dash in the payment note.
function routes(source: string) {
  const lines = source.split(/\r?\n/);
  const header = '| I need to... | Go to |';
  expect(lines.filter((line) => line === header)).toHaveLength(1);
  const start = lines.indexOf(header) + 1;
  expect(lines[start]).toMatch(/^\|-{3,}\|-{3,}\|$/);
  const rows: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('|')) break;
    expect(line).toMatch(/^\| [^|]+ \| [^|]+ \|$/);
    rows.push(line.replaceAll(' \u2014 ', ' -- '));
  }
  expect(rows).toHaveLength(16);
  expect(new Set(rows.map((row) => row.split('|')[1].trim())).size).toBe(rows.length);
  return rows;
}

const core = readFileSync(
  resolve(__dirname, '../../../../vendor/nbb/bootstrap/NBB_CORE.md'),
  'utf8',
);

it.each(TOOL_GENERATORS)('$tool preserves every route in the pinned NBB core', ({ render }) => {
  expect(routes(render(config, {}))).toEqual(routes(core));
});
