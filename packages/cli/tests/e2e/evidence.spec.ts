import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const cli = resolve(__dirname, '../../dist/cli.js');
it.skipIf(!existsSync(cli))(
  'runs the documented evidence gate without initializing or writing a project',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'nsb-gate-'));
    const doc = readFileSync(resolve(__dirname, '../../../../docs/evidence.md'), 'utf8');
    const [receipt, rule, gate] = Array.from(
      doc.matchAll(/```json\n(.*?)\n```/gs),
      (match) => match[1],
    );
    const result = join(dir, 'result.json');
    const expected = join(dir, 'rule.json');
    function run(status: number, verdict: string) {
      const proc = spawnSync(
        process.execPath,
        [cli, 'evidence', '--expect', 'rule.json', '--result', 'result.json'],
        { cwd: dir, encoding: 'utf8', timeout: 10000 },
      );
      expect(proc.status).toBe(status);
      expect(JSON.parse(proc.stdout).verdict).toBe(verdict);
      expect(proc.stderr).toBe('');
    }
    try {
      expect(JSON.parse(gate).command).toBe('nsb evidence --expect rule.json --result result.json');
      writeFileSync(expected, rule);
      run(2, 'unverified');
      writeFileSync(result, receipt);
      run(0, 'pass');
      expect(readFileSync(result, 'utf8')).toBe(receipt);
      expect(readFileSync(expected, 'utf8')).toBe(rule);
      const failure = JSON.stringify({ ...JSON.parse(receipt), result: 'fail' });
      writeFileSync(result, failure);
      run(2, 'unverified');
      const pinned = {
        ...JSON.parse(rule),
        sha256: createHash('sha256').update(failure).digest('hex'),
      };
      writeFileSync(expected, JSON.stringify(pinned));
      run(1, 'fail');
      writeFileSync(expected, JSON.stringify({ ...pinned, expected: 'fail' }));
      run(2, 'unverified');

      // A usage error shares exit 1 but reports no check verdict.
      const invalid = spawnSync(
        process.execPath,
        [cli, 'evidence', '--expect', 'rule.json', '--result', 'result.json', '--json'],
        { cwd: dir, encoding: 'utf8', timeout: 10000 },
      );
      expect(invalid.status).toBe(1);
      expect(invalid.stdout).toBe('');
      expect(invalid.stderr).toContain('--json');
      expect(readdirSync(dir).sort()).toEqual(['result.json', 'rule.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  45000,
);
