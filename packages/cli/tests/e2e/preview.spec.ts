import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = path.resolve(__dirname, '../../dist/cli.js');
const project = {
  version: '1.0',
  governance: { profile: 'professional' },
  confidence: { factors: {}, thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 } },
  permissions: { deny: ['Write(private-sentinel.txt)'] },
  tools: { enabled: ['claude', 'codex'] },
};

describe.skipIf(!existsSync(cli))('preview --json', () => {
  let dir: string;
  let config: string;
  let custom: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nbcli-preview-'));
    config = path.join(dir, '.mbf', 'mbf-governance.yaml');
    custom = path.join(dir, '.mbf', 'custom-anchors.yaml');
    mkdirSync(path.dirname(config));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (result.error) throw result.error;
    return result;
  }

  function preview(verdict: 'ready' | 'warning' | 'blocked') {
    const result = run('preview', '--json');
    expect(result.status).toBe(verdict === 'blocked' ? 1 : 0);
    expect(result.stdout + result.stderr).not.toContain('private-sentinel');
    const payload = JSON.parse(result.stdout);
    expect(payload).toEqual({
      schemaVersion: 1,
      verdict,
      policyRevision: verdict === 'blocked' ? null : expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    return payload.policyRevision;
  }

  it('emits a repeatable revision accepted by check without mutating the project', () => {
    const source = JSON.stringify(project);
    writeFileSync(config, source);
    writeFileSync(custom, '# Add custom anchors here\n');
    writeFileSync(path.join(dir, 'AGENTS.md'), 'existing instructions');
    const revision = preview('ready');
    expect(preview('ready')).toBe(revision);
    const check = run('check', 'AGENTS.md', '--policy-revision', revision, '--json');
    expect(check.status).toBe(0);
    expect(JSON.parse(check.stdout).policyRevision).toBe(revision);
    expect(run('preview').stdout).toContain('Files that would be written');
    expect(readdirSync(dir).sort()).toEqual(['.mbf', 'AGENTS.md']);
    expect(readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')).toBe('existing instructions');
    expect(readdirSync(path.dirname(config)).sort()).toEqual([
      'custom-anchors.yaml',
      'mbf-governance.yaml',
    ]);
    expect(readFileSync(config, 'utf8')).toBe(source);
    expect(readFileSync(custom, 'utf8')).toBe('# Add custom anchors here\n');
  }, 30_000);

  it('reports warning with a policy revision', () => {
    writeFileSync(config, JSON.stringify({ ...project, budgets: {} }));
    preview('warning');
  });

  it('blocks missing, malformed and schema-invalid policies without parser output', () => {
    preview('blocked');
    writeFileSync(config, 'private-sentinel: [');
    preview('blocked');
    writeFileSync(
      config,
      JSON.stringify({ ...project, permissions: { deny: 'private-sentinel' } }),
    );
    preview('blocked');
    writeFileSync(config, JSON.stringify(project));
    for (const malformed of ['private-sentinel: [', 'custom: [{id: private-sentinel}]']) {
      writeFileSync(custom, malformed);
      preview('blocked');
    }
  }, 30_000);

  it('blocks empty and partially renderable tool selections', () => {
    for (const enabled of [[], ['claude', 'private-sentinel']]) {
      writeFileSync(config, JSON.stringify({ ...project, tools: { enabled } }));
      preview('blocked');
      expect(readdirSync(dir)).toEqual(['.mbf']);
    }
  });

  it('blocks unsupported YAML tags without printing source excerpts on either stream', () => {
    const valid = JSON.stringify(project);
    writeFileSync(config, '!private-sentinel ' + valid);
    preview('blocked');
    writeFileSync(config, valid);
    writeFileSync(custom, 'custom: !private-sentinel []');
    preview('blocked');
  });
});
