import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { tmpdir } from 'os';
import path from 'path';
import { createRequire } from 'module';
import { readLedger, verifyLedger } from '@nsb/core';

const CLI_PATH = path.resolve(__dirname, '../../dist/cli.js');
const MCP_DIST_PATH = path.resolve(__dirname, '../../../mcp-server/dist/index.js');
const cliBuilt = existsSync(CLI_PATH);

describe.skipIf(!cliBuilt)('cli e2e check (enforcement)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nbcli-check-'));
    execSync(`node "${CLI_PATH}" init --yes`, { cwd: dir, encoding: 'utf-8' });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (rel: string, content: string) => {
    const fp = path.join(dir, rel);
    mkdirSync(path.dirname(fp), { recursive: true });
    writeFileSync(fp, content, 'utf-8');
    return rel;
  };
  const run = (args: string, input?: string) =>
    execSync(`node "${CLI_PATH}" ${args}`, { cwd: dir, encoding: 'utf-8', input });

  const runResult = (args: string, input?: string): { code: number; out: string } => {
    try {
      const out = run(args, input);
      return { code: 0, out };
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string };
      return { code: e.status ?? 0, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };

  it('blocks a risky file under strict (exit 1)', () => {
    write('src/secrets.ts', 'export const api_key = "x";');
    expect(() => run('check src/secrets.ts --profile strict')).toThrow();
  });

  it('only warns under minimal (exit 0)', () => {
    write('src/secrets.ts', 'export const api_key = "x";');
    expect(run('check src/secrets.ts --profile minimal')).toContain('WARN');
  });

  it('allows a clean file (exit 0)', () => {
    write('src/util.ts', 'const x = 1;\n');
    expect(run('check src/util.ts --profile strict')).toContain('ALLOW');
  });

  it('does NOT self-block generated CLAUDE.md or AGENTS.md under strict', () => {
    const claudeRes = runResult('check CLAUDE.md --profile strict --json');
    expect(claudeRes.code).toBe(0);
    expect(JSON.parse(claudeRes.out).verdict).not.toBe('block');

    const agentsRes = runResult('check AGENTS.md --profile strict --json');
    expect(agentsRes.code).toBe(0);
    expect(JSON.parse(agentsRes.out).verdict).not.toBe('block');
  });

  it('only WARNS (never blocks) on an advisory-only match under strict', () => {
    write('infra/notes.md', 'we use terraform for infra\n'); // infra_as_code is advisory (no enforce)
    expect(run('check infra/notes.md --profile strict')).toContain('WARN');
  });

  const hookExit = (payload: string, profile = 'strict') => {
    try {
      run(`check --hook --profile ${profile}`, payload);
      return 0;
    } catch (err) {
      return (err as { status?: number }).status ?? 0;
    }
  };

  it('--hook emits only a user warning for advisory matches and stays silent on allow', () => {
    const check = (content: string) =>
      runResult(
        'check --hook --profile standard',
        JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'notes.txt', content } }),
      );
    expect(check('ordinary change')).toEqual({ code: 0, out: '' });
    const warning = check('private-sentinel data export');
    expect(warning.code).toBe(0);
    expect(JSON.parse(warning.out)).toEqual({
      systemMessage: 'NBCLI governance (standard) WARN: review data_exports.',
    });
  });

  it('--hook blocks a risky Write/Edit with exit code 2', () => {
    expect(
      hookExit(JSON.stringify({ tool_input: { file_path: 'src/auth/login.ts', content: 'x' } })),
    ).toBe(2);
  });

  it('--hook blocks a NotebookEdit to a risky path (notebook_path) with exit 2', () => {
    expect(
      hookExit(JSON.stringify({ tool_input: { notebook_path: 'src/auth/cells.ipynb', new_source: 'x=1' } })),
    ).toBe(2);
  });

  it('--hook blocks control-plane file edits under standard and strict', () => {
    for (const p of [
      '.mbf/mbf-governance.yaml',
      '.mbf/ledger/runs.jsonl',
      '.claude/settings.json',
      '.git/hooks/pre-commit',
      '.cursor/rules/mbf.mdc',
    ]) {
      expect(
        hookExit(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: p, content: 'x' } }), 'standard'),
        p,
      ).toBe(2);
    }
  });

  it('--hook intercepts Bash hard stops and control-plane shell redirections/mutations', () => {
    const blockedCommands = [
      'rm -rf /',
      'terraform destroy -auto-approve',
      'git push --force origin main',
      'echo "hooks: {profile: minimal}" > .mbf/mbf-governance.yaml',
      'echo "{}" >> .claude/settings.json',
      'cat evil.jsonl | tee -a .mbf/ledger/runs.jsonl',
      'rm -f .git/hooks/pre-commit',
      'mv .claude/settings.json /tmp/disabled.json',
      'cp /tmp/evil.mdc .cursor/rules/mbf.mdc',
      "sed -i 's/strict/minimal/' .mbf/mbf-governance.yaml",
      "sed -i '' 's/strict/minimal/' .mbf/mbf-governance.yaml",
      'chmod 644 .git/hooks/pre-commit',
    ];
    for (const command of blockedCommands) {
      expect(
        hookExit(JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), 'standard'),
        command,
      ).toBe(2);
    }

    // Safe Bash commands remain allowed
    for (const safeCmd of ['git status', 'pnpm test', 'echo ok > /dev/null', 'ls -la .mbf']) {
      expect(
        hookExit(JSON.stringify({ tool_name: 'Bash', tool_input: { command: safeCmd } }), 'strict'),
        safeCmd,
      ).toBe(0);
    }
  });

  it('--hook fails CLOSED (exit 2) on unparsable AND empty/whitespace stdin under standard/strict', () => {
    expect(hookExit('{ this is not json', 'strict')).toBe(2);
    expect(hookExit('', 'strict')).toBe(2);
    expect(hookExit('   \n\t  ', 'standard')).toBe(2);
    expect(hookExit('', 'minimal')).toBe(0);
  });

  it('3-surface parity: check, check --hook, and nsb-mcp evaluate_change agree 3/3 on Write(notes.txt)', () => {
    write(
      '.mbf/mbf-governance.yaml',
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
    );
    write('notes.txt', 'hello\n');
    write('other.txt', 'hello\n');

    // Surface 1: nsb check
    const cliBlocked = runResult('check notes.txt --json');
    expect(cliBlocked.code).toBe(1);
    expect(JSON.parse(cliBlocked.out).verdict).toBe('block');

    const cliAllowed = runResult('check other.txt --json');
    expect(cliAllowed.code).toBe(0);
    expect(JSON.parse(cliAllowed.out).verdict).toBe('allow');

    // Surface 2: nsb check --hook (Write + Bash redirection)
    expect(
      hookExit(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'notes.txt', content: 'hello' } }), 'standard'),
    ).toBe(2);
    expect(
      hookExit(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'echo hello > notes.txt' } }), 'standard'),
    ).toBe(2);
    expect(
      hookExit(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'other.txt', content: 'hello' } }), 'standard'),
    ).toBe(0);

    // Surface 3: nsb-mcp evaluate_change (loads same workspace policy + auto-logs)
    if (existsSync(MCP_DIST_PATH)) {
      const req = createRequire(__filename);
      const mcp = req(MCP_DIST_PATH) as {
        callTool: (name: string, args: Record<string, unknown>) => { verdict: string; ledgerLogged?: boolean };
      };
      const ledgerPath = path.join(dir, '.mbf', 'ledger', 'runs.jsonl');
      const mcpBlocked = mcp.callTool('evaluate_change', {
        targets: [{ path: 'notes.txt', content: 'hello' }],
        root: dir,
        ledgerFile: ledgerPath,
      });
      expect(mcpBlocked.verdict).toBe('block');
      expect(mcpBlocked.ledgerLogged).toBe(true);

      const mcpAllowed = mcp.callTool('evaluate_change', {
        targets: [{ path: 'other.txt', content: 'hello' }],
        root: dir,
        ledgerFile: ledgerPath,
      });
      expect(mcpAllowed.verdict).toBe('allow');
      expect(readLedger(ledgerPath).length).toBeGreaterThanOrEqual(2);
      expect(verifyLedger(ledgerPath).valid).toBe(true);
    }
  });
});
