import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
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

    function run(exe: string, args: string[], input = '', cwd = root) {
      const r = spawnSync(exe, args, {
        cwd,
        encoding: 'utf8',
        input,
        timeout: 15_000,
        env: {
          ...process.env,
          PATH: dir + path.delimiter + process.env.PATH,
          NSB_DISABLE_HOOKS: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CEILING_DIRECTORIES: dir,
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
    const commit = () =>
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test');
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
      mkdirSync(path.dirname(pre), { recursive: true });
      settings = path.join(root, '.claude/settings.json');
      config = path.join(root, '.mbf/mbf-governance.yaml');
      writeFileSync(config, project);
      writeFileSync(path.join(root, 'plain.txt'), 'original');
      rev = revision();
      expect(rev).toMatch(/^[a-f0-9]{64}$/);
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('installs, enforces and removes only the editor command outside Git', () => {
      rmSync(path.join(root, '.git'), { recursive: true });
      expect(git('rev-parse', '--show-toplevel').status).not.toBe(0);
      expect(nsb('hooks', 'status').status).toBe(0);
      expect(nsb('hooks', 'uninstall').status).toBe(0);
      const result = install(rev);
      expect(result.status).toBe(0);
      expect(result.stdout + result.stderr).toContain('skipped pre-commit');
      expect(existsSync(path.join(root, '.git'))).toBe(false);
      expect(contents(settings)).toContain('--policy-revision ' + rev);
      expect(editor('plain.txt').status).toBe(0);
      expect(editor('notes.txt').status).toBe(2);
      expect(nsb('hooks', 'status').status).toBe(0);
      expect(nsb('hooks', 'uninstall').status).toBe(0);
      expect(contents(settings)).not.toContain('nsb check');
    }, 30_000);

    it('ignores pin examples outside the managed pre-commit block', () => {
      const user = '#!/bin/sh\n# nsb check --staged --policy-revision example\n';
      writeFileSync(pre, user);
      expect(nsb('hooks', 'install').status).toBe(0);
      const before = contents(pre);
      expect(nsb('hooks', 'status').stdout.match(/installed \(standalone\)/g)).toHaveLength(2);
      expect(nsb('hooks', 'install').status).toBe(0);
      expect(contents(pre)).toBe(before);
      expect(nsb('hooks', 'uninstall').status).toBe(0);
      expect(contents(pre)).toBe(user);
    }, 30_000);

    it('keeps the Git pin if the editor command is gone', () => {
      expect(install(rev).status).toBe(0);
      const pinned = contents(pre);
      const status = nsb('hooks', 'status');
      expect(status.status).toBe(0);
      expect(status.stdout.match(/installed \(pinned\)/g)).toHaveLength(2);
      unlinkSync(settings);
      const result = nsb('hooks', 'install');
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toContain('Existing policy pin');
      expect(contents(pre)).toBe(pinned);
      expect(existsSync(settings)).toBe(false);
    }, 30_000);

    it('rejects a pinned installation below the checkout root before writing', () => {
      const sub = path.join(root, 'nested');
      mkdirSync(sub);
      const args = [cli, 'hooks', 'install', '--policy-revision', rev];
      const result = run(process.execPath, args, '', sub);
      expect(result.status).toBe(1);
      expect(result.stdout + result.stderr).toContain('project root');
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);
      expect(existsSync(path.join(sub, '.claude'))).toBe(false);
    }, 30_000);

    it('refuses invalid actions and install-only flags without changing either hook', () => {
      expect(install(rev).status).toBe(0);
      const before = [contents(pre), contents(settings)];
      const invalid = nsb('hooks', 'unknown');
      expect(invalid.status).toBe(1);
      expect(invalid.stdout + invalid.stderr).toContain('Expected install, uninstall or status');
      for (const action of ['status', 'uninstall']) {
        const result = nsb('hooks', action, '--policy-revision', rev);
        expect(result.status).toBe(1);
        expect(result.stdout + result.stderr).toContain('applies only to hooks install');
      }
      expect([contents(pre), contents(settings)]).toEqual(before);
    }, 30_000);

    it('uses the same pin in both hosts and checks a staged rename destination', () => {
      expect(install(rev).status).toBe(0);
      expect(contents(pre)).toContain('nsb check --staged --policy-revision ' + rev);
      expect(contents(settings)).toContain('nsb check --hook --policy-revision ' + rev);
      expect(editor('plain.txt').status).toBe(0);
      expect(editor('notes.txt').status).toBe(2);
      expect(git('add', 'plain.txt').status).toBe(0);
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
      expect(commit().status).toBe(0);
      const prior = git('rev-parse', 'HEAD').stdout;
      writeFileSync(path.join(root, 'plain.txt'), 'second');
      expect(git('add', 'plain.txt').status).toBe(0);
      for (const [source, reason] of [
        [project + '\n', 'policy_revision_mismatch'],
        ['permissions: [', 'invalid_policy'],
        [null, 'unavailable_policy'],
      ] as const) {
        if (source === null) unlinkSync(config);
        else writeFileSync(config, source);
        const check = editor('plain.txt');
        expect(check.status).toBe(2);
        expect(check.stderr).toContain(reason);
        const denied = commit();
        expect(denied.status).toBe(1);
        expect(denied.stderr + denied.stdout).toContain(reason);
        expect(git('rev-parse', 'HEAD').stdout).toBe(prior);
        expect(git('show', ':plain.txt').stdout).toBe('second');
        expect(contents(path.join(root, 'plain.txt'))).toBe('second');
      }
      writeFileSync(config, project);
      expect(commit().status).toBe(0);
    }, 30_000);

    it('refuses malformed or unreadable project policy before installing either hook', () => {
      writeFileSync(config, 'permissions: [');
      const malformed = install(rev);
      expect(malformed.status).toBe(1);
      expect(malformed.stdout + malformed.stderr).toContain('invalid_policy');
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);

      // A directory fails reliably even on runners with elevated file permissions.
      unlinkSync(config);
      mkdirSync(config);
      const unavailable = install(rev);
      expect(unavailable.status).toBe(1);
      expect(unavailable.stdout + unavailable.stderr).toContain('unavailable_policy');
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);
    });

    it('allows standalone defaults in a project with no policy, while a pin requires one', () => {
      rmSync(path.dirname(config), { recursive: true });
      const refused = install(rev);
      expect(refused.status).toBe(1);
      expect(refused.stdout + refused.stderr).toContain('unavailable_policy');
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);
      expect(nsb('hooks', 'install').status).toBe(0);
      expect(contents(pre) + contents(settings)).not.toContain('--policy-revision');
      expect(editor('plain.txt').status).toBe(0);
      expect(git('add', 'plain.txt').status).toBe(0);
      expect(commit().status).toBe(0);
      expect(git('show', 'HEAD:plain.txt').stdout).toBe('original');
      expect(existsSync(config)).toBe(false);
    }, 30_000);

    it('runs a pinned check before a user hook can exit successfully', () => {
      writeFileSync(pre, '#!/bin/sh\nexit 0\n');
      expect(install(rev).status).toBe(0);
      writeFileSync(path.join(root, 'notes.txt'), 'must stay staged');
      expect(git('add', 'notes.txt').status).toBe(0);
      const result = commit();
      expect(result.status).toBe(1);
      expect(result.stderr + result.stdout).toContain('Write(notes.txt)');
      expect(git('rev-parse', '--verify', 'HEAD').status).not.toBe(0);
      expect(nsb('hooks', 'uninstall').status).toBe(0);
      expect(contents(pre)).toBe('#!/bin/sh\nexit 0\n');
    }, 30_000);

    it('rejects a stale or malformed pin before touching either destination', () => {
      for (const pin of ['0'.repeat(64), 'x', rev + ' extra', '']) {
        const result = install(pin);
        expect(result.status).toBe(1);
        expect(result.stdout + result.stderr).toContain(
          pin === '0'.repeat(64) ? 'policy_revision_mismatch' : 'invalid_policy',
        );
        expect(existsSync(pre)).toBe(false);
        expect(existsSync(settings)).toBe(false);
      }
    }, 30_000);

    it('upgrades, rotates and uninstalls without silently dropping a pin or unrelated hooks', () => {
      const custom = '#!/bin/sh\n\necho user-hook\n\n';
      writeFileSync(pre, custom, { mode: 0o700 });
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
      expect(contents(pre)).toBe(custom);
      expect(statSync(pre).mode & 0o777).toBe(0o700);
      expect(contents(settings)).toContain('echo keep-me');
      expect(contents(pre) + contents(settings)).not.toContain('nsb check');
    }, 30_000);

    it('refuses changed managed sections and never appends shell commands to Python hooks', () => {
      const python = '#!/usr/bin/env python3\nprint("user hook")\n';
      writeFileSync(pre, python);
      expect(install(rev).status).toBe(1);
      expect(nsb('hooks', 'install').status).toBe(1);
      expect(contents(pre)).toBe(python);
      expect(existsSync(settings)).toBe(false);

      writeFileSync(pre, '#!/bin/sh\n');
      expect(install(rev).status).toBe(0);
      const ready = contents(pre);
      const saved = contents(settings);
      const end = '# <<< nbcli managed <<<';
      for (const edited of [
        ready.replace(end, 'echo user-hook\n' + end),
        ready.replace(end, ''),
        ready + ready,
      ]) {
        writeFileSync(pre, edited);
        expect(install(rev).status).toBe(1);
        expect(nsb('hooks', 'uninstall').status).toBe(1);
        expect(contents(pre)).toBe(edited);
        expect(contents(settings)).toBe(saved);
      }
    }, 30_000);

    it('refuses malformed settings, linked targets and redirected Git hooks before writes', () => {
      mkdirSync(path.dirname(settings));
      writeFileSync(settings, '{');
      expect(install(rev).status).toBe(1);
      for (const action of ['status', 'uninstall']) {
        expect(nsb('hooks', action).status).toBe(1);
      }
      expect(contents(settings)).toBe('{');
      expect(existsSync(pre)).toBe(false);
      unlinkSync(settings);
      symlinkSync(config, settings);
      expect(install(rev).status).toBe(1);
      expect(contents(config)).toBe(project);
      expect(existsSync(pre)).toBe(false);
      unlinkSync(settings);
      expect(git('config', 'core.hooksPath', 'custom').status).toBe(0);
      expect(nsb('hooks', 'status').status).toBe(1);
      expect(install(rev).status).toBe(1);
      expect(existsSync(pre)).toBe(false);
      expect(existsSync(settings)).toBe(false);
    }, 30_000);
  },
);
