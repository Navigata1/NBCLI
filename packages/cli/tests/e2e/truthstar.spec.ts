import { execFileSync } from 'child_process';
import {
  mkdtempSync,
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  linkSync,
} from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  ALL_TOOLS,
  TOOL_GENERATORS,
  getGenerator,
  resolveOutPath,
} from '../../src/generators/registry';

const cli = path.resolve(__dirname, '../../dist/cli.js');

describe.skipIf(!existsSync(cli))('optional project handoff', () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const skill = () => file(getGenerator('skill')!.relPath);
  const configPath = () => file('.mbf/mbf-governance.yaml');
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, NO_COLOR: '1', CI: '1' },
    });
  const checks = [
    ['doctor'],
    ['validate'],
    ['preview'],
    ['update', '--dry-run'],
    ['update', '--check'],
    ['update'],
  ];
  const expectBlocked = (args: string[], reason: RegExp) => {
    let failure;
    try {
      run(...args);
    } catch (error) {
      failure = error as { status: number; stdout: string; stderr: string };
    }
    expect(failure?.status, args.join(' ')).toBe(1);
    const output = `${failure?.stdout}\n${failure?.stderr}`;
    expect(output, args.join(' ')).toMatch(reason);
    expect(output).not.toMatch(/\n\s+at /);
    return output;
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nsb-page-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('rejects broken opt-ins before a first write, including symlinks', () => {
    const page = file('TRUTHSTAR.md');
    expect(() => run('init', '--yes', '--truthstar')).toThrow(/TRUTHSTAR/);
    expectBlocked(['init', '--dry-run', '--truthstar'], /BLOCKED/);
    writeFileSync(page, '');
    expect(() => run('init', '--yes', '--truthstar')).toThrow(/TRUTHSTAR/);
    if (process.platform !== 'win32') {
      rmSync(page);
      writeFileSync(file('another.md'), 'Other');
      symlinkSync(file('another.md'), page);
      expect(() => run('init', '--yes', '--truthstar')).toThrow(/TRUTHSTAR/);
      rmSync(page);
      linkSync(file('another.md'), page);
      expectBlocked(['init', '--yes', '--truthstar'], /TRUTHSTAR\.md/);
    }
    expect(existsSync(file('.mbf'))).toBe(false);
  }, 30000);

  it('rejects an unknown or empty tool selection on opt-in', () => {
    writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
    expectBlocked(['init', '--yes', '--truthstar', '--tools', 'unknown'], /Unknown tool/);
    expect(existsSync(file('.mbf'))).toBe(false);
    run('init', '--yes', '--truthstar', '--tools', 'codex');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    settings.tools.enabled = [];
    writeFileSync(configPath(), stringify(settings));
    for (const args of [...checks, ['skill', 'add']]) {
      const output = expectBlocked(args, /tools\.enabled/);
      if (args[0] === 'doctor') expect(output).not.toContain('Tool outputs checked');
      if (args[0] === 'preview') expect(output).not.toContain('AGENTS.md');
    }
    expect(existsSync(skill())).toBe(false);
  }, 30000);

  it('reports an invalid selection without rendering default files or checking invalid config', () => {
    writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
    run('init', '--yes', '--truthstar', '--tools', 'codex');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    settings.tools.enabled = 42;
    writeFileSync(configPath(), stringify(settings));
    const doctor = expectBlocked(['doctor'], /Governance config invalid/);
    expect(doctor).not.toMatch(/Tool outputs checked|TruthStar/);
    for (const args of [['preview'], ['update', '--dry-run'], ['update'], ['skill', 'add']]) {
      const output = expectBlocked(args, /BLOCKED|Invalid project policy/);
      expect(output).not.toContain('AGENTS.md');
    }
    expect(existsSync(skill())).toBe(false);
  }, 30000);

  it.each(['doctor', 'validate'])(
    'attributes bad tools to tool selection in %s',
    (command) => {
      run('init', '--yes', '--tools', 'codex');
      const settings = parse(readFileSync(configPath(), 'utf8'));
      for (const enabled of [[], ['unknown']]) {
        for (const truthstar of [undefined, false]) {
          settings.tools = { enabled, truthstar };
          writeFileSync(configPath(), stringify(settings));
          const report = expectBlocked([command], /tools\.enabled/);
          expect(report).toContain('Tool selection');
          expect(report).not.toMatch(/TruthStar|Tool outputs checked/);
        }
      }
      settings.tools = { enabled: ['codex'], truthstar: true };
      writeFileSync(configPath(), stringify(settings));
      const missing = expectBlocked([command], /TRUTHSTAR\.md/);
      expect(missing).toContain('TruthStar');
      expect(missing).not.toContain('Tool selection');
    },
    30_000,
  );

  it('exits nonzero for blocked dry runs with the flag absent or disabled', () => {
    run('init', '--yes', '--tools', 'codex');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    settings.tools.enabled = [];
    const anchors = file('.mbf/anchors.yaml');
    writeFileSync(anchors, 'untouched');
    for (const truthstar of [undefined, false]) {
      settings.tools.truthstar = truthstar;
      writeFileSync(configPath(), stringify(settings));
      for (const args of [
        ['preview'],
        ['update', '--dry-run'],
        ['update'],
        ['update', '--check'],
        ['update', '--tools', 'codex'],
      ]) {
        const output = expectBlocked(args, /BLOCKED/);
        expect(readFileSync(anchors, 'utf8')).toBe('untouched');
        expect(output).not.toMatch(/AGENTS\.md|CLAUDE\.md|SKILL\.md|anchors\.yaml/);
      }
    }
  }, 30000);

  it('blocks malformed and schema-invalid settings before a preview can offer writes', () => {
    run('init', '--yes', '--tools', 'codex');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    settings.tools.truthstar = 'false';
    for (const input of [stringify(settings), 'bad: [private-sentinel', 'tools: {}']) {
      writeFileSync(configPath(), input);
      const output = expectBlocked(['preview'], /Invalid project policy/);
      expect(output).not.toMatch(/private-sentinel|AGENTS[.]md|Planned writes/);
      const machine = expectBlocked(['preview', '--json'], /"verdict":\s*"blocked"/);
      expect(machine).not.toMatch(/private-sentinel|AGENTS[.]md/);
    }
  }, 30000);

  it('regenerates old standalone skills without losing the unstamped original', () => {
    run('init', '--yes', '--tools', 'codex');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    const folder = path.dirname(skill());
    const backups = () => readdirSync(folder).filter((f) => f.endsWith('.bak'));
    run('skill', 'add');
    const original = readFileSync(skill());
    expect(backups()).toEqual([]);
    for (const [i, profile] of ['strict', 'minimal'].entries()) {
      if (i === 1) {
        settings.tools.truthstar = false;
        writeFileSync(skill(), readFileSync(skill(), 'utf8') + 'Local amendment');
      }
      const before = readFileSync(skill());
      const known = backups();
      settings.hooks = { profile };
      writeFileSync(configPath(), stringify(settings));
      run('skill', 'add');
      const updated = readFileSync(skill(), 'utf8');
      expect(updated).toContain('## Hook profile: ' + profile);
      expect(updated).not.toMatch(/nbcli-generated|Local amendment|TRUTHSTAR[.]md/);
      const copies = backups().filter((f) => !known.includes(f));
      expect(copies).toHaveLength(1);
      const copy = path.join(folder, copies[0]!);
      expect(readFileSync(copy)).toEqual(i === 0 ? original : before);
      if (process.platform !== 'win32') expect(statSync(copy).mode & 0o077).toBe(0);
      run('skill', 'add');
      expect(backups()).toHaveLength(i + 1);
    }
  }, 30000);

  it('restricts skill installation to its destination even with another edited tool', () => {
    writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
    run('init', '--yes', '--truthstar');
    const original = readFileSync(skill(), 'utf8');
    const anchors = readFileSync(file('.mbf/anchors.yaml'), 'utf8');
    writeFileSync(file('AGENTS.md'), 'Keep my changes');
    rmSync(skill());
    run('skill', 'add');
    expect(readFileSync(skill(), 'utf8')).toBe(original);
    expect(readFileSync(file('AGENTS.md'), 'utf8')).toBe('Keep my changes');
    expect(readFileSync(file('.mbf/anchors.yaml'), 'utf8')).toBe(anchors);
    expectBlocked(['doctor'], /Preserve local instructions/);
  }, 30000);

  it('only opts in explicitly and keeps the project page independent of drift checks', () => {
    const page = file('TRUTHSTAR.md');
    const entry = file('AGENTS.md');
    const config = file('.mbf/mbf-governance.yaml');
    writeFileSync(page, 'Project draft');
    run('init', '--yes', '--tools', 'codex');
    const original = readFileSync(entry, 'utf8');
    expect(original).not.toContain('TRUTHSTAR.md');
    const settings = parse(readFileSync(config, 'utf8'));
    settings.tools.truthstar = 'false';
    writeFileSync(config, stringify(settings));
    expect(() => run('validate')).toThrow();
    expect(() => run('update')).toThrow(/boolean/);
    expectBlocked(['skill', 'add'], /boolean/);
    settings.tools.truthstar = true;
    writeFileSync(config, stringify(settings));
    expect(() => run('update', '--check')).toThrow();
    run('update', '--dry-run');
    expect(readFileSync(entry, 'utf8')).toBe(original);
    run('update');
    expect(readFileSync(entry, 'utf8')).toContain('TRUTHSTAR.md');
    writeFileSync(page, 'Project revision');
    run('update', '--check');
    settings.tools.truthstar = false;
    writeFileSync(config, stringify(settings));
    run('update');
    expect(readFileSync(entry, 'utf8')).toBe(original);
    expect(readFileSync(page, 'utf8')).toBe('Project revision');
  }, 30000);

  it('checks edited default outputs even when tools.enabled is omitted', () => {
    writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
    run('init', '--yes', '--truthstar');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    delete settings.tools.enabled;
    writeFileSync(configPath(), stringify(settings));
    run('doctor');
    run('validate');
    const original = readFileSync(skill(), 'utf8');
    const edited = original.replace('TRUTHSTAR.md', 'Local handoff');
    writeFileSync(skill(), edited);
    for (const args of [...checks, ['skill', 'add']]) {
      expectBlocked(args, /Preserve local instructions/);
      expect(readFileSync(skill(), 'utf8')).toBe(edited);
    }
    run('update', '--tools', 'codex');
    expect(readFileSync(skill(), 'utf8')).toBe(edited);
    rmSync(skill());
    run('skill', 'add');
    run('skill', 'add');
    expect(readFileSync(skill(), 'utf8')).toBe(original);
    run('update', '--check');
  }, 30000);

  it('protects an explicitly added skill outside the selected tools and keeps opt-out bytes', () => {
    run('init', '--yes', '--tools', 'codex');
    run('skill', 'add');
    const original = readFileSync(skill(), 'utf8');
    expect(original).not.toContain('TRUTHSTAR.md');
    const settings = parse(readFileSync(configPath(), 'utf8'));
    settings.tools.truthstar = false;
    writeFileSync(configPath(), stringify(settings));
    run('skill', 'add');
    expect(readFileSync(skill(), 'utf8')).toBe(original);
    writeFileSync(skill(), 'Local skill');
    expectBlocked(['skill', 'add'], /Preserve local instructions/);
    expect(readFileSync(skill(), 'utf8')).toBe('Local skill');
    if (process.platform !== 'win32') {
      rmSync(skill());
      symlinkSync(file('AGENTS.md'), skill());
      const before = readFileSync(file('AGENTS.md'), 'utf8');
      expectBlocked(['skill', 'add'], /regular, unlinked file/);
      expect(readFileSync(file('AGENTS.md'), 'utf8')).toBe(before);
      rmSync(skill());
    }
    writeFileSync(skill(), original);
    settings.tools.truthstar = true;
    writeFileSync(configPath(), stringify(settings));
    writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
    expectBlocked(['skill', 'add'], /unstamped/);
    expect(readFileSync(skill(), 'utf8')).toBe(original);
    writeFileSync(skill(), 'Local skill');
    run('update');
    run('validate');
    run('doctor');
    run('preview');
    expectBlocked(['skill', 'add'], /Preserve local instructions/);
    expect(readFileSync(skill(), 'utf8')).toBe('Local skill');
    rmSync(skill());
    run('skill', 'add');
    expect(readFileSync(skill(), 'utf8').match(/TRUTHSTAR\.md/g)).toHaveLength(1);
    run('update', '--check', '--tools', 'skill');
  }, 30000);

  it.skipIf(process.platform === 'win32')(
    'rejects linked skill files and directories across checks and writes',
    () => {
      writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
      run('init', '--yes', '--truthstar', '--tools', 'skill');
      const original = readFileSync(skill(), 'utf8');
      const other = file('original.md');
      writeFileSync(other, original);
      rmSync(skill());
      symlinkSync(other, skill());
      for (const args of [...checks, ['skill', 'add']])
        expectBlocked(args, /regular, unlinked file/);
      rmSync(skill());
      linkSync(other, skill());
      expectBlocked(['skill', 'add'], /regular, unlinked file/);
      rmSync(file('.claude'), { recursive: true });
      symlinkSync(dir, file('.claude'));
      for (const args of [...checks, ['skill', 'add']]) expectBlocked(args, /output directory/);
      expect(existsSync(file('skills'))).toBe(false);
      expect(readFileSync(other, 'utf8')).toBe(original);
    },
    30000,
  );

  it('preserves hand-managed instructions and refuses an alias of the page', () => {
    const entry = file('AGENTS.md');
    const page = file('TRUTHSTAR.md');
    writeFileSync(page, 'Handoff');
    writeFileSync(entry, 'Local rules');
    expect(() => run('init', '--yes', '--tools', 'codex', '--truthstar', '--force')).toThrow(
      /Preserve/,
    );
    expect(existsSync(file('.mbf'))).toBe(false);
    expect(readFileSync(entry, 'utf8')).toBe('Local rules');
    rmSync(entry);
    run('init', '--yes', '--tools', 'codex', '--truthstar');
    writeFileSync(entry, 'Changed locally');
    expect(() => run('update')).toThrow(/Preserve/);
    expect(readFileSync(entry, 'utf8')).toBe('Changed locally');
    if (process.platform !== 'win32') {
      rmSync(entry);
      symlinkSync(page, entry);
      expect(() => run('update')).toThrow(/regular, unlinked file/);
      expect(() => run('preview')).toThrow();
      expect(readFileSync(page, 'utf8')).toBe('Handoff');
    }
  }, 30000);

  it.skipIf(process.platform === 'win32')(
    'rejects linked output directories before writing',
    () => {
      writeFileSync(file('TRUTHSTAR.md'), 'Handoff');
      symlinkSync(dir, file('.cursor'));
      expect(() => run('init', '--yes', '--tools', 'cursor', '--truthstar')).toThrow(
        /output directory/,
      );
      expect(existsSync(file('.mbf'))).toBe(false);
      expect(existsSync(file('rules'))).toBe(false);
    },
    30000,
  );

  it('regenerates one pointer on every host and reports a removed page', () => {
    const page = file('TRUTHSTAR.md');
    writeFileSync(page, 'Private fixture text');
    run('init', '--yes', '--truthstar', '--tools', ALL_TOOLS.join(','));
    run('validate');
    run('update', '--check');
    const outputs = new Set(TOOL_GENERATORS.map((g) => resolveOutPath(dir, g)));
    const before = [...outputs].map((p) => readFileSync(p, 'utf8'));
    run('update');
    run('update', '--check');
    const after = [...outputs].map((p) => readFileSync(p, 'utf8'));
    expect(after).toEqual(before);
    for (const body of after) {
      expect(body.match(/TRUTHSTAR\.md/g)).toHaveLength(1);
      expect(body).not.toContain('Private fixture text');
    }
    expect(readFileSync(page, 'utf8')).toBe('Private fixture text');
    const preview = JSON.parse(run('preview', '--json'));
    expect(preview.policyRevision).toMatch(/^[a-f0-9]{64}$/);
    rmSync(page);
    const refusal = expectBlocked(['preview', '--json'], /"verdict":\s*"blocked"/);
    expect(JSON.parse(refusal)).toEqual({
      schemaVersion: 1,
      verdict: 'blocked',
      policyRevision: null,
    });
    for (const args of [...checks, ['skill', 'add']]) expectBlocked(args, /TRUTHSTAR\.md/);
    writeFileSync(page, '');
    expectBlocked(['skill', 'add'], /TRUTHSTAR\.md/);
    expect([...outputs].map((p) => readFileSync(p, 'utf8'))).toEqual(before);
  }, 30000);
});
