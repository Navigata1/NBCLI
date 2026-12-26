import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { tmpdir } from 'os';
import path from 'path';

const CLI_PATH = path.resolve(__dirname, '../../dist/cli.js');
const cliBuilt = existsSync(CLI_PATH);

describe.skipIf(!cliBuilt)('cli e2e sandbox + workflow validate', () => {
  let dir: string;
  const run = (args: string) =>
    execSync(`node "${CLI_PATH}" ${args}`, {
      cwd: dir,
      encoding: 'utf-8',
      env: { ...process.env, NO_COLOR: '1', CI: '1' },
    });
  const runExit = (args: string): { out: string; code: number } => {
    try {
      return { out: run(args), code: 0 };
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string };
      return { out: (e.stdout ?? '') + (e.stderr ?? ''), code: e.status ?? 0 };
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'nbcli-sandbox-'));
    run('init --yes');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('sandbox run --print emits a network-off docker command (no Docker needed)', () => {
    const out = run('sandbox run --print -- echo hi');
    expect(out).toContain('docker run --rm --network none');
    expect(out).toContain(':/work');
  });

  it('workflow plan then validate → valid', () => {
    run('workflow plan');
    expect(run('workflow validate')).toContain('valid');
  });

  it('workflow validate on a malformed plan → invalid (exit 1)', () => {
    writeFileSync(path.join(dir, 'bad.json'), '{"name":"x"}');
    const { code } = runExit('workflow validate --file bad.json');
    expect(code).toBe(1);
  });

  it('rejects each missing or empty stage handoff in an otherwise valid plan', () => {
    run('workflow plan');
    const file = path.join(dir, '.mbf', 'workflows', 'review.json');
    const original = readFileSync(file, 'utf-8');
    for (const key of ['input', 'output', 'adversarial_verify']) {
      for (const value of [undefined, '   ']) {
        const plan = JSON.parse(original);
        plan.stages[0][key] = value;
        writeFileSync(file, JSON.stringify(plan));
        const { code, out } = runExit('workflow validate');
        expect(code).toBe(1);
        expect(out).toContain(`stages[0].${key}`);
      }
    }
  }, 30_000);

  it('checks every supplied alias and requires an active verification stage', () => {
    run('workflow plan');
    const file = path.join(dir, '.mbf', 'workflows', 'review.json');
    const plan = JSON.parse(readFileSync(file, 'utf-8'));
    const first = plan.stages[0];
    first.inputs = [first.input];
    first.outputs = [first.output];
    delete first.input;
    delete first.output;
    for (const stage of plan.stages) stage.adversarial_verify = false;
    const validate = () => {
      writeFileSync(file, JSON.stringify(plan));
      return runExit('workflow validate');
    };
    expect(validate().code).toBe(1);
    first.check = 'Confirm each input is covered';
    expect(validate().code).toBe(0);
    delete first.check;
    first.verification = 'Check the result against the original inputs';
    delete first.adversarial_verify;
    expect(validate().code).toBe(0);

    const valid = { ...first, input: 'task', output: 'decision', check: 'Test the claim' };
    for (const [field, bad, diagnostic] of [
      ['input', ' ', 'input'],
      ['inputs', ['valid', ' '], 'input'],
      ['output', ' ', 'output'],
      ['outputs', [], 'output'],
      ['check', false, 'check'],
      ['verification', '', 'verification'],
      ['adversarial_verify', 'no', 'adversarial_verify'],
    ] as const) {
      plan.stages[0] = { ...valid, [field]: bad };
      const { code, out } = validate();
      expect(code).toBe(1);
      expect(out).toContain(`stages[0].${diagnostic}`);
    }
  }, 30_000);
});
