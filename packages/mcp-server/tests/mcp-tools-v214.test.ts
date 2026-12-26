import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { appendEntry, readLedger, verifyLedger } from '@nsb/core';
import { callTool } from '../src/mcp';

describe('mcp tools v2.14+ (workspace-aware, fail-closed, auto-logging)', () => {
  let dir: string;
  let ledgerFile: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nbcli-mcpaudit-'));
    ledgerFile = path.join(dir, '.mbf', 'ledger', 'runs.jsonl');
    process.env.NSB_LEDGER = ledgerFile;
  });

  afterEach(() => {
    delete process.env.NSB_LEDGER;
    rmSync(dir, { recursive: true, force: true });
  });

  it('evaluate_change blocks an auth path under strict and auto-logs to ledger', () => {
    const r = callTool('evaluate_change', {
      targets: [{ path: 'src/auth/login.ts' }],
      profile: 'strict',
      root: dir,
    }) as { verdict: string; ledgerLogged: boolean };
    expect(r.verdict).toBe('block');
    expect(r.ledgerLogged).toBe(true);
    const entries = readLedger(ledgerFile);
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toContain('evaluate_change: block');
    expect(verifyLedger(ledgerFile).valid).toBe(true);
  });

  it('evaluate_change allows ordinary code under strict and auto-logs to ledger', () => {
    const r = callTool('evaluate_change', {
      targets: [{ path: 'src/util.ts', content: 'export const x = 1;' }],
      profile: 'strict',
      root: dir,
    }) as { verdict: string; ledgerLogged: boolean };
    expect(r.verdict).toBe('allow');
    expect(r.ledgerLogged).toBe(true);
    expect(readLedger(ledgerFile)).toHaveLength(1);
  });

  it('evaluate_change fails CLOSED on missing or non-array targets and logs the block', () => {
    for (const badArgs of [{}, { targets: 'src/app.ts' }, { targets: null }, { targets: [null] }]) {
      const r = callTool('evaluate_change', { ...badArgs, root: dir }) as {
        verdict: string;
        error?: string;
      };
      expect(r.verdict).toBe('block');
      expect(r.error).toBe('invalid_targets');
    }
    expect(readLedger(ledgerFile)).toHaveLength(4);
    expect(verifyLedger(ledgerFile).valid).toBe(true);
  });

  it('evaluate_change loads workspace .mbf/mbf-governance.yaml permissions.deny and custom-anchors.yaml', () => {
    mkdirSync(path.join(dir, '.mbf'), { recursive: true });
    writeFileSync(
      path.join(dir, '.mbf', 'mbf-governance.yaml'),
      [
        'version: "1.0"',
        'governance:',
        '  profile: professional',
        'hooks:',
        '  profile: standard',
        'permissions:',
        '  deny:',
        '    - "Write(notes.txt)"',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(
      path.join(dir, '.mbf', 'custom-anchors.yaml'),
      [
        'custom:',
        '  - id: custom_block',
        '    patterns: ["DANGER_MARKER"]',
        '    adjustment: -0.9',
        '    reason: "Custom danger marker"',
        '    target: content',
        '    enforce: true',
      ].join('\n'),
      'utf-8',
    );

    const denyRes = callTool('evaluate_change', {
      targets: [{ path: 'notes.txt', content: 'hello' }],
      root: dir,
    }) as { verdict: string };
    expect(denyRes.verdict).toBe('block');

    const customRes = callTool('evaluate_change', {
      targets: [{ path: 'src/app.ts', content: 'DANGER_MARKER' }],
      root: dir,
    }) as { verdict: string };
    expect(customRes.verdict).toBe('block');

    const safeRes = callTool('evaluate_change', {
      targets: [{ path: 'src/safe.ts', content: 'export const ok = true;' }],
      root: dir,
    }) as { verdict: string };
    expect(safeRes.verdict).toBe('allow');
  });

  it('rejects empty lists and malformed targets, even in a mixed request', () => {
    for (const targets of [
      [],
      [{}],
      [{ path: '   ' }],
      [{ content: 'no path' }],
      [{ path: 'safe.ts', kind: 'unknown' }],
      [{ path: 'safe.ts' }, { path: 'bad.ts', content: 7 }],
      [{ path: '<bash>', kind: 'bash', content: '' }],
    ]) {
      expect(callTool('evaluate_change', { targets, root: dir })).toMatchObject({
        verdict: 'block',
        error: 'invalid_targets',
        ledgerLogged: true,
      });
    }
  });

  it('refuses caller-supplied anchor overrides in project mode', () => {
    const args = { root: dir, targets: [{ path: 'src/util.ts' }], anchors: {} };
    expect(callTool('evaluate_change', args)).toMatchObject({ verdict: 'allow' });
    for (const guard of [
      { requireProjectPolicy: true },
      { expectedPolicyRevision: 'a'.repeat(64) },
      { requireProjectPolicy: 'false' },
    ]) {
      expect(callTool('evaluate_change', { ...args, ...guard })).toMatchObject({
        verdict: 'block',
        error: 'invalid_policy',
        ledgerLogged: true,
      });
    }
  });

  it('blocks malformed replacement libraries without logging their input or a revision', () => {
    const rule = {
      id: 'review',
      patterns: ['notes.txt'],
      adjustment: -1,
      reason: 'review',
      enforce: true,
    };
    const targets = [{ path: 'notes.txt' }];
    const bad = [
      false,
      0,
      '',
      null,
      [],
      { custom: 'private-sentinel' },
      { custom: [null] },
      { custom: [{ ...rule, patterns: ['regex:['] }] },
      { custom: [{ ...rule, patterns: ['  '] }] },
      { custom: [{ ...rule, enforce: 'false' }] },
    ];
    for (const anchors of bad) {
      const result = callTool('evaluate_change', { root: dir, targets, anchors });
      expect(result).toMatchObject({
        verdict: 'block',
        error: 'invalid_policy',
        ledgerLogged: true,
      });
      expect(result).not.toHaveProperty('policyRevision');
    }
    const entries = readLedger(ledgerFile);
    expect(entries).toHaveLength(bad.length);
    expect(JSON.stringify(entries)).not.toContain('private-sentinel');
    for (const entry of entries) {
      expect(entry.payload).toMatchObject({ verdict: 'block', error: 'invalid_policy', paths: [] });
      expect(entry.payload).not.toHaveProperty('policyRevision');
    }
    expect(
      callTool('evaluate_change', { root: dir, targets, anchors: { custom: [rule] } }),
    ).toMatchObject({
      verdict: 'block',
      matches: [expect.objectContaining({ id: rule.id })],
    });
    expect(verifyLedger(ledgerFile).valid).toBe(true);
  });

  it('list_anchors returns the active anchor library including control_plane and hard_stops', () => {
    const a = callTool('list_anchors', { root: dir }) as Record<string, unknown>;
    expect(Object.keys(a)).toContain('security');
    expect(Object.keys(a)).toContain('control_plane');
    expect(Object.keys(a)).toContain('hard_stops');
  });

  it('audit_query summarizes the ledger', () => {
    appendEntry(ledgerFile, { kind: 'spend', costUsd: 2, tokens: 100 });
    const q = callTool('audit_query', {}) as { count: number; spend: { totalUsd: number } };
    expect(q.count).toBeGreaterThanOrEqual(1);
    expect(q.spend.totalUsd).toBeGreaterThanOrEqual(2);
  });
});
