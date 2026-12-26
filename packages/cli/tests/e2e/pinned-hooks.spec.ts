import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const cli = path.resolve(__dirname, '../../dist/cli.js');
const project = JSON.stringify({
  version: '1.0',
  governance: { profile: 'professional' },
  confidence: { factors: {}, thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 } },
  permissions: { deny: ['Write(notes.txt)'] },
});

// Run the exact commands the installer writes. The editor itself is outside this test.
describe.skipIf(process.platform === 'win32' || (!process.env.CI && !existsSync(cli)))(
  'pinned hook installation',
  () => {
    let dir: string;
    let root: string;
    let config: string;
    let pre: string;
    let settings: string;
    let rev: string;

    function run(exe: string, args: string[], input = '') {
      const r = spawnSync(exe, args, {
        cwd: root,
        encoding: 'utf8',
        input,
        timeout: 15_000,
        env: {
          ...process.env,
          PATH: dir + path.delimiter + process.env.PATH,
          NSB_DISABLE_HOOKS: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          NSB_LEDGER: path.join(dir, 'ledger.jsonl'),
        },
      });
      if (r.error) throw r.error;
      return r;
    }

    const nsb = (...args: string[]) => run(process.execPath, [cli, ...args]);
    const git = (...args: string[]) => run('git', args);
    const install = (pin: string) => nsb('hooks', 'install', '--policy-revision', pin);
    const contents = (file: string) => readFileSync(file, 'utf8');
    const revision = () => JSON.parse(nsb('check', 'plain.txt', '--json').stdout).policyRevision;
    const editor = (name: string) => {
      const command = JSON.parse(contents(settings)).hooks.PreToolUse[0].hooks[0].command;
      return run(
        'sh',
        ['-c', command],
        JSON.stringify({
          tool_name: 'Write',
          tool_input: { file_path: path.join(root, name), content: 'test' },
        }),
      );
    };

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'nsb-hooks-'));
      root = path.join(dir, 'example');
      mkdirSync(path.join(root, '.mbf'), { recursive: true });
      symlinkSync(cli, path.join(dir, 'nsb'));
      expect(git('init', '-q').status).toBe(0);
      pre = path.join(root, '.git/hooks/pre-commit');
      settings = path.join(root, '.claude/settings.json');
      config = path.join(root, '.mbf/mbf-governance.yaml');
      writeFileSync(config, project);
      writeFileSync(path.join(root, 'plain.txt'), 'original');
      rev = revision();
      expect(rev).toMatch(/^[a-f0-9]{64}$/);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('uses the same pin in both hosts and checks a staged rename destination', () => {
      expect(install(rev).status).toBe(0);
      expect(contents(pre)).toContain('nsb check --staged --policy-revision ' + rev);
      expect(contents(settings)).toContain('nsb check --hook --policy-revision ' + rev);
      expect(editor('plain.txt').status).toBe(0);
      expect(editor('notes.txt').status).toBe(2);
      expect(git('add', 'plain.txt').status).toBe(0);
      const commit = () =>
        git(
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          'test',
        );
      expect(commit().status).toBe(0);
      const before = git('rev-parse', 'HEAD').stdout;
      expect(git('mv', 'plain.txt', 'notes.txt').status).toBe(0);
      const denied = commit();
      expect(denied.status).toBe(1);
      expect(denied.stderr).toContain('Write(notes.txt)');
      expect(git('rev-parse', 'HEAD').stdout).toBe(before);
      expect(contents(path.join(root, 'notes.txt'))).toBe('original');
    }, 30_000);

    it('blocks changed, malformed and missing policy in both installed commands', () => {
      expect(install(rev).status).toBe(0);
      expect(git('add', 'plain.txt').status).toBe(0);
      for (const source of [project + '\n', 'permissions: [', null]) {
        if (source === null) unlinkSync(config);
        else writeFileSync(config, source);
        expect(editor('plain.txt').status).toBe(2);
        expect(git('hook', 'run', 'pre-commit').status).toBe(1);
        expect(contents(path.join(root, 'plain.txt'))).toBe('original');
      }
    }, 30_000);

    it('rejects a stale or malformed pin before touching either destination', () => {
      for (const pin of ['0'.repeat(64), 'x', rev + ' extra', '']) {
        expect(install(pin).status).toBe(1);
        expect(existsSync(pre)).toBe(false);
        expect(existsSync(settings)).toBe(false);
      }
    }, 30_000);

    it('upgrades, rotates and uninstalls without silently dropping a pin or unrelated hooks', () => {
      writeFileSync(pre, '#!/bin/sh\necho user-hook\n');
      expect(nsb('hooks', 'install').status).toBe(0);
      const obj = JSON.parse(contents(settings));
      obj.hooks.PreToolUse[0].hooks.push({ type: 'command', command: 'echo keep-me' });
      writeFileSync(settings, JSON.stringify(obj));
      expect(install(rev).status).toBe(0);
      writeFileSync(config, project + '\n');
      const next = revision();
      expect(next).not.toBe(rev);
      expect(install(next).status).toBe(0);
      const after = [contents(pre), contents(settings)];
      expect(nsb('hooks', 'install').status).toBe(1);
      expect(install(rev).status).toBe(1);
      expect(install(next).status).toBe(0);
      expect([contents(pre), contents(settings)]).toEqual(after);
      for (const file of after) {
        expect(file).not.toContain(rev);
        expect(file.split(next)).toHaveLength(2);
      }
      expect(nsb('hooks', 'uninstall').status).toBe(0);
      expect(contents(pre)).toContain('echo user-hook');
      expect(contents(settings)).toContain('echo keep-me');
      expect(contents(pre) + contents(settings)).not.toContain('nsb check');
    }, 30_000);

    it('refuses malformed settings, linked targets and redirected Git hooks before writes', () => {
      mkdirSync(path.dirname(settings));
      writeFileSync(settings, '{');
      expect(install(rev).status).toBe(1);
      expect(contents(settings)).toBe('{');
      expect(existsSync(pre)).toBe(false);
      unlinkSync(settings);
      symlinkSync(config, settings);
      expect(install(rev).status).toBe(1);
      expect(contents(config)).toBe(project);
      expect(existsSync(pre)).toBe(false);
      unlinkSync(settings);
      expect(git('config', 'core.hooksPath', 'custom').status).toBe(0);
      expect(install(rev).status).toBe(1);
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);
    }, 30_000);
  },
);
