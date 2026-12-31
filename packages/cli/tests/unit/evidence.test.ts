import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyEvidence } from '../../src/commands/evidence';

const claim = { target: 'export', revision: 'rev-1', check: 'rows', artifact: 'report' };
const receipt = { schema: 'truthstar-result-v1', ...claim, result: 'pass' };
let root: string;
const check = (rule = 'rule.json', result = 'out/report.json') =>
  verifyEvidence(root, rule, result);
function write(file: string, data: string | Buffer) {
  writeFileSync(join(root, file), data);
}
function fixture(bytes: string | Buffer, overrides = {}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  write(
    'rule.json',
    JSON.stringify({
      schema: 'truthstar-expect-v1',
      ...claim,
      expected: 'pass',
      sha256,
      ...overrides,
    }),
  );
  write('out/report.json', bytes);
}

describe('evidence for one claim', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'nsb-evidence-'));
    mkdirSync(join(root, 'out'));
    fixture(JSON.stringify(receipt));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('accepts only a matching result and distinguishes a real failure', () => {
    expect(check().verdict).toBe('pass');
    fixture(JSON.stringify({ ...receipt, result: 'fail' }));
    expect(check().verdict).toBe('fail');
  });
  it('refuses a changed result even if only whitespace changed', () => {
    write('out/report.json', JSON.stringify(receipt) + '\n');
    expect(check().verdict).toBe('unverified');
  });
  it.each(['schema', 'target', 'revision', 'check', 'artifact', 'result'])(
    'rejects mismatched %s despite a valid digest',
    (key) => {
      fixture(JSON.stringify({ ...receipt, [key]: 'unrelated' }));
      expect(check().verdict).toBe('unverified');
    },
  );
  it.each([
    { expected: 'fail' },
    { target: ' ' },
    { sha256: '' },
    { schema: 'other' },
    { check: 42 },
    { command: 'exit 0' },
  ])('refuses an invalid expectation %o', (overrides) => {
    fixture(JSON.stringify(receipt), overrides);
    expect(check().verdict).toBe('unverified');
  });
  it('rejects duplicate keys, extra fields, invalid UTF-8, malformed and oversized files', () => {
    for (const bytes of [
      '{"res\\u0075lt":"fail",' + JSON.stringify(receipt).slice(1),
      JSON.stringify({ ...receipt, command: 'echo private-data' }),
      Buffer.from([0xff]),
      'not json',
      'null',
      ' '.repeat(16 * 1024) + JSON.stringify(receipt),
    ]) {
      fixture(bytes);
      expect(check().verdict).toBe('unverified');
    }
  });
  it('does not echo untrusted data', () => {
    fixture(JSON.stringify({ ...receipt, target: 'echo private-data' }));
    expect(JSON.stringify(check())).not.toContain('private-data');
  });
  it('rejects traversal, absolute paths, directories and absent files on either side', () => {
    for (const path of ['out/../rule.json', join(root, 'rule.json'), '.', 'missing']) {
      expect(check(path).verdict).toBe('unverified');
      expect(check(undefined, path).verdict).toBe('unverified');
    }
  });
  it.skipIf(process.platform === 'win32')('refuses linked files and ancestor directories', () => {
    symlinkSync('out', join(root, 'alias'));
    symlinkSync('out/report.json', join(root, 'linked'));
    expect(check(undefined, 'alias/report.json').verdict).toBe('unverified');
    expect(check(undefined, 'linked').verdict).toBe('unverified');
    linkSync(join(root, 'out/report.json'), join(root, 'copy'));
    expect(check().verdict).toBe('unverified');
  });
});
