import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readLedger, verifyLedger } from '@nsb/core';

const cli = path.resolve(__dirname, '../../dist/cli.js');
const mcp = path.resolve(__dirname, '../../../mcp-server/dist/mcp-cli.js');
const project = JSON.stringify({
  version: '1.0',
  governance: { profile: 'professional' },
  confidence: { factors: {}, thresholds: { high: 0.8, medium: 0.5, low: 0.3, uncertain: 0 } },
  permissions: { deny: ['Write(notes.txt)'] },
});

// CI builds both packages before testing. Exercise the actual protocol, not a library import.
describe.skipIf(!process.env.CI && (!existsSync(cli) || !existsSync(mcp)))(
  'project policy over CLI, PreToolUse and MCP stdio',
  () => {
    let dir: string;
    let config: string;
    let ledger: string;

    beforeEach(() => {
      dir = mkdtempSync(path.join(tmpdir(), 'nbcli-project-check-'));
      config = path.join(dir, '.mbf', 'mbf-governance.yaml');
      ledger = path.join(dir, '.mbf', 'ledger', 'runs.jsonl');
      mkdirSync(path.dirname(config));
      writeFileSync(config, project);
      for (const file of ['notes.txt', 'other.txt', 'src/auth/login.ts']) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(path.join(dir, file), 'plain');
      }
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    function run(args: string[], input = '') {
      const result = spawnSync(process.execPath, args, {
        cwd: dir,
        input,
        encoding: 'utf8',
        timeout: 15_000,
        env: { ...process.env, NSB_LEDGER: ledger, NSB_DISABLE_HOOKS: '0' },
      });
      if (result.error) throw result.error;
      return result;
    }

    function callMcp(name: string, args: Record<string, unknown>, expectError = false) {
      const requests = [
        {
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'nbcli-test', version: '1' },
          },
        },
        { method: 'notifications/initialized' },
        { id: 2, method: 'tools/call', params: { name, arguments: args } },
      ];
      const input = requests.map((r) => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join('');
      const server = run([mcp], input);
      expect(server.status, server.stderr).toBe(0);
      const replies = server.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(replies.find((r) => r.id === 1)?.result.serverInfo.name).toBe('north-star-build');
      const reply = replies.find((r) => r.id === 2)?.result;
      expect(Boolean(reply?.isError)).toBe(expectError);
      return JSON.parse(reply.content[0].text);
    }

    function check(
      file: string,
      verdict: 'allow' | 'block',
      options: {
        profile?: string;
        revision?: string;
        error?: string;
      } = {},
    ) {
      const { profile, revision, error } = options;
      const flags = revision ? ['--policy-revision', revision] : ['--require-project-policy'];
      if (profile) flags.push('--profile', profile);
      const manual = run([cli, 'check', file, '--json', ...flags]);
      const call = { tool_name: 'Write', tool_input: { file_path: file, content: 'plain' } };
      const hook = run([cli, 'check', '--hook', ...flags], JSON.stringify(call));
      const remote = callMcp('evaluate_change', {
        targets: [{ path: file, content: 'plain' }],
        profile,
        requireProjectPolicy: !revision,
        expectedPolicyRevision: revision,
      });
      expect(manual.status, manual.stderr).toBe(verdict === 'block' ? 1 : 0);
      expect(hook.status, hook.stderr).toBe(verdict === 'block' ? 2 : 0);
      const local = JSON.parse(manual.stdout);
      expect(Object.keys(local).sort()).toEqual(
        [
          'profile',
          'verdict',
          'totalAdjustment',
          'enforceAdjustment',
          'reasons',
          'matches',
          error ? 'error' : 'policyRevision',
        ].sort(),
      );
      for (const result of [local, remote]) {
        expect(result.verdict).toBe(verdict);
        expect(result.error).toBe(error);
        if (!error) expect(result.policyRevision).toMatch(/^[a-f0-9]{64}$/);
      }
      if (error) expect(hook.stderr).toContain(error);
      expect(remote.policyRevision).toBe(local.policyRevision);
      expect(remote.ledgerLogged).toBe(true);
      expect(verifyLedger(ledger).valid).toBe(true);
      expect(readLedger(ledger).at(-1)?.payload).toMatchObject({ verdict });
      if (file.trim()) expect(readFileSync(path.join(dir, file), 'utf8')).toBe('plain');
      return local.policyRevision as string;
    }

    it('agrees on a deny, a neutral target and a strict auth target without writing them', () => {
      const revision = check('notes.txt', 'block');
      expect(check('other.txt', 'allow', { revision })).toBe(revision);
      expect(check('src/auth/login.ts', 'block', { profile: 'strict' })).not.toBe(revision);
    }, 45_000);

    it('blocks an invalid target, a malformed project and a missing required policy', () => {
      check('   ', 'block', { error: 'invalid_targets' });
      writeFileSync(config, 'permissions: [');
      check('other.txt', 'block', { error: 'invalid_policy' });
      unlinkSync(config);
      check('other.txt', 'block', { error: 'unavailable_policy' });
      const standalone = run([cli, 'check', 'other.txt', '--json']);
      expect(standalone.status).toBe(0);
      expect(JSON.parse(standalone.stdout).policyRevision).toBeUndefined();
    }, 45_000);

    it('rejects malformed revisions consistently and refuses an unknown eval profile', () => {
      check('other.txt', 'block', { revision: 'A'.repeat(64), error: 'invalid_policy' });
      const result = run([cli, 'eval', '--profile', 'unknown', '--json']);
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stdout)).toEqual({ error: 'invalid_policy' });
      for (const expectedPolicyRevision of [null, false, 23, [], {}, 'x', '']) {
        const reply = callMcp('evaluate_change', {
          targets: [{ path: 'other.txt', content: 'plain' }],
          expectedPolicyRevision,
        });
        expect(reply.verdict).toBe('block');
        expect(reply.error).toBe('invalid_policy');
        expect(reply.policyRevision).toBeUndefined();
      }
    }, 45_000);

    it('rejects a stale revision even if the target and resolved rules are unchanged', () => {
      const revision = check('other.txt', 'allow');
      writeFileSync(config, project + '\n');
      check('other.txt', 'block', { revision, error: 'policy_revision_mismatch' });
    }, 45_000);

    it('stops evaluation and export without exposing policy text or overwriting an export', () => {
      const output = path.join(dir, 'existing.rego');
      writeFileSync(output, 'previous policy');
      const refuses = (error: string) => {
        for (const args of [
          ['eval'],
          ['eval', '--json'],
          ['policy', 'export'],
          ['policy', 'export', '--out', output],
        ]) {
          const result = run([cli, ...args]);
          expect(result.status, args.join(' ')).toBe(1);
          expect(result.stdout + result.stderr).not.toMatch(/private-sentinel|\n\s+at /);
          if (args.includes('--json')) expect(JSON.parse(result.stdout)).toEqual({ error });
          else expect(result.stderr).toContain(error);
          if (args[0] === 'policy') expect(result.stdout).toBe('');
        }
        expect(readFileSync(output, 'utf8')).toBe('previous policy');
      };
      writeFileSync(config, '!private-sentinel ' + project);
      refuses('invalid_policy');
      writeFileSync(config, project);
      mkdirSync(path.join(dir, '.mbf', 'custom-anchors.yaml'));
      refuses('unavailable_policy');
    }, 45_000);

    it('fails project checks when a hook is disabled or a target cannot be read', () => {
      const missing = run([cli, 'check', 'absent.txt', '--require-project-policy', '--json']);
      expect(missing.status).toBe(1);
      expect(JSON.parse(missing.stdout).error).toBe('invalid_targets');
      const disabled = { profile: 'standard', disabled: ['pre-tool-use'] };
      writeFileSync(config, JSON.stringify({ ...JSON.parse(project), hooks: disabled }));
      const hook = run([cli, 'check', '--hook', '--require-project-policy'], '{}');
      expect(hook.status).toBe(2);
      expect(hook.stderr).toContain('hook_disabled');
    });

    it('never attaches a workspace revision to an override or malformed replacement', () => {
      const targets = [{ path: 'notes.txt' }];
      for (const anchors of [false, 0, '', null]) {
        const rejected = callMcp('evaluate_change', { targets, anchors });
        expect(rejected).toMatchObject({ verdict: 'block', error: 'invalid_policy' });
        expect(rejected).not.toHaveProperty('policyRevision');
      }
      const replacement = callMcp('evaluate_change', { targets, anchors: {} });
      expect(replacement.verdict).toBe('allow');
      expect(replacement).not.toHaveProperty('policyRevision');
      for (const entry of readLedger(ledger))
        expect(entry.payload).not.toHaveProperty('policyRevision');
      expect(verifyLedger(ledger).valid).toBe(true);
    }, 45_000);

    it('keeps workspace and ledger locations under stdio host control', () => {
      const override = path.join(dir, 'other-ledger.jsonl');
      const result = callMcp('evaluate_change', {
        root: path.join(dir, 'other'),
        ledgerFile: override,
        requireProjectPolicy: true,
        targets: [{ path: 'notes.txt', content: 'plain' }],
      });
      expect(result.verdict).toBe('block');
      expect(result.error).toBeUndefined();
      expect(existsSync(override)).toBe(false);
      expect(readLedger(ledger)[0].payload).toMatchObject({
        policyRevision: result.policyRevision,
      });
      const args = { root: path.join(dir, 'other'), score: 0.9 };
      expect(callMcp('list_anchors', args).permissions[0].id).toBe('perm_deny_0');
      expect(callMcp('verify_autonomy', args).allow).toBe(true);
      writeFileSync(config, '!private-sentinel [');
      for (const name of ['list_anchors', 'verify_autonomy']) {
        expect(callMcp(name, args, true)).toEqual({ error: 'invalid_policy' });
      }
    }, 45_000);
  },
);
