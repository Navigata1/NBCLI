import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { loadAnchorsFromFile, loadEffectivePolicy, matchAnchors, toCedar, toRego } from '../src';
import type { AnchorCollection } from '../src/types/config';

const anchors: AnchorCollection = {
  security: [
    { id: 'auth_path', patterns: ['/auth/'], adjustment: -0.3, reason: 'auth', target: 'path', match: 'substring', enforce: true },
    { id: 'env_files', patterns: ['regex:(^|/)\\.env$'], adjustment: -0.4, reason: 'env', target: 'path', enforce: true },
    { id: 'pem', patterns: ['*.pem'], adjustment: -0.4, reason: 'pem', target: 'path', enforce: true },
    { id: 'raw_sql', patterns: ['select'], adjustment: -0.35, reason: 'sql', target: 'content', match: 'substring' },
  ],
};

describe('toRego', () => {
  const rego = toRego(anchors);

  it('emits a package + allow default that flips on deny', () => {
    expect(rego).toContain('package nbcli.governance');
    expect(rego).toContain('default allow := true');
    expect(rego).toContain('allow := false if { count(deny) > 0 }');
  });

  it('substring path anchor compiles to case-insensitive contains() — NOT regex', () => {
    expect(rego).toContain('contains(lower(input.path), "/auth/")');
    expect(rego).not.toContain('regex.match("(?i)auth"');
  });

  it('regex anchor compiles to a case-insensitive regex.match()', () => {
    expect(rego).toContain('regex.match("(?i)');
    expect(rego).toContain('.env');
  });

  it('glob anchor compiles to an anchored case-insensitive regex', () => {
    expect(rego).toContain('regex.match("(?i)^.*');
    expect(rego).toContain('.pem');
  });

  it('enforced → deny, advisory → warn, with always-defined seed sets', () => {
    expect(rego).toContain('deny contains msg');
    expect(rego).toContain('warn contains msg');
    expect(rego).toContain('deny contains msg if { false');
  });
});

describe('toCedar', () => {
  const cedar = toCedar(anchors);

  it('path substring anchor → forbid + path like', () => {
    expect(cedar).toContain('forbid (principal, action, resource)');
    expect(cedar).toContain('resource.path like "*/auth/*"');
  });

  it('regex and glob anchors are skipped honestly (Cedar limitation)', () => {
    expect(cedar).toContain('skipped env_files');
    expect(cedar).toContain('skipped pem');
  });

  it('advisory anchors are not forbidden', () => {
    expect(cedar).not.toContain('select');
  });
});

describe('loader + loadEffectivePolicy', () => {
  it('loadAnchorsFromFile preserves enforce and surface fields', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nbcli-loader-'));
    try {
      const file = path.join(dir, 'custom.yaml');
      writeFileSync(
        file,
        [
          'security:',
          '  - id: custom_secret',
          '    patterns: ["TOP_SECRET"]',
          '    adjustment: -0.9',
          '    reason: "Custom enforced secret"',
          '    target: content',
          '    surface: bash_or_exec',
          '    enforce: true',
        ].join('\n'),
        'utf-8',
      );
      const loaded = loadAnchorsFromFile(file);
      expect(loaded.security[0].enforce).toBe(true);
      expect(loaded.security[0].surface).toBe('bash_or_exec');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loadEffectivePolicy merges built-in + custom anchors + permissions.deny + mbf-governance.yaml', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nbcli-effpol-'));
    try {
      mkdirSync(path.join(dir, '.mbf'), { recursive: true });
      writeFileSync(
        path.join(dir, '.mbf', 'mbf-governance.yaml'),
        [
          'version: "1.0"',
          'governance:',
          '  profile: enterprise',
          'hooks:',
          '  profile: strict',
          '  disabled:',
          '    - raw_sql',
          'permissions:',
          '  deny:',
          '    - "Write(notes.txt)"',
          '  destructive_gates:',
          '    - "git push --force"',
        ].join('\n'),
        'utf-8',
      );
      writeFileSync(
        path.join(dir, '.mbf', 'custom-anchors.yaml'),
        [
          'custom:',
          '  - id: custom_block',
          '    patterns: ["FORBIDDEN_TOKEN"]',
          '    adjustment: -0.8',
          '    reason: "Custom block"',
          '    target: content',
          '    enforce: true',
        ].join('\n'),
        'utf-8',
      );

      const policy = loadEffectivePolicy(dir, { builtInAnchors: anchors });
      expect(policy.profile).toBe('strict');
      expect(policy.disabledHooks).toEqual(['raw_sql']);
      expect(policy.anchors.custom?.[0]?.enforce).toBe(true);

      // Compiled Write(notes.txt) matches notes.txt path
      const noteMatches = matchAnchors(policy.anchors, [{ path: 'notes.txt', content: 'hi' }]);
      expect(noteMatches.some((m) => m.enforce && m.id.startsWith('perm_deny_'))).toBe(true);

      // Compiled destructive_gates are bash_or_exec so CLAUDE.md is NOT self-blocked
      const docMatches = matchAnchors(policy.anchors, [{ path: 'CLAUDE.md', content: 'Never run git push --force' }]);
      expect(docMatches.some((m) => m.id.startsWith('perm_destructive_'))).toBe(false);
      const bashMatches = matchAnchors(policy.anchors, [{ path: '<bash>', content: 'git push --force', kind: 'bash' }]);
      expect(bashMatches.some((m) => m.id.startsWith('perm_destructive_'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
