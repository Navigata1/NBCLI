import { Command } from 'commander';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { TextDecoder } from 'node:util';

const identity = ['target', 'revision', 'check', 'artifact'];
const limit = 16 * 1024;
type Verdict = { verdict: 'pass' | 'fail' | 'unverified'; reason: string };

function unverified(reason: string): Verdict {
  return { verdict: 'unverified', reason };
}

// Accept small, project-local receipts only. Do not open devices, pipes or linked files.
function readLocal(root: string, name: string): Buffer {
  if (!name || path.isAbsolute(name) || name.includes(':') || name.split(/[/\\]/).includes('..')) {
    throw new Error('Expected a project-relative path');
  }
  const file = path.resolve(root, name);
  let dir = root;
  for (const part of path.relative(root, file).split(path.sep).slice(0, -1)) {
    dir = path.join(dir, part);
    if (!lstatSync(dir).isDirectory()) throw new Error('Expected an ordinary local directory');
  }
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > limit) {
    throw new Error('Expected a small local file');
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.dev !== entry.dev ||
      info.ino !== entry.ino ||
      info.size !== entry.size
    ) {
      throw new Error('File changed');
    }
    const bytes = Buffer.alloc(info.size + 1);
    if (readSync(fd, bytes) !== info.size) throw new Error('Incomplete receipt');
    return bytes.subarray(0, info.size);
  } finally {
    closeSync(fd);
  }
}

// Both formats are flat objects of strings. Reject duplicate keys, even escaped aliases.
function parse(bytes: Buffer, schema: string, fields: string[]): Record<string, string> {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const record = JSON.parse(text);
  const keys = ['schema', ...identity, ...fields];
  const pairs = text.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1;
  if (
    record?.schema !== schema ||
    pairs !== keys.length ||
    Object.keys(record).length !== keys.length ||
    !keys.every(
      (key) =>
        Object.hasOwn(record, key) &&
        typeof record[key] === 'string' &&
        record[key].trim() !== '' &&
        record[key] === record[key].trim(),
    )
  ) {
    throw new Error('Invalid record');
  }
  return record;
}

/** Check a single frozen claim. Never interpret a command or a path from the receipt. */
export function verifyEvidence(root: string, expectation: string, result: string): Verdict {
  let rule: Record<string, string>;
  try {
    rule = parse(readLocal(root, expectation), 'truthstar-expect-v1', ['expected', 'sha256']);
    if (rule.expected !== 'pass' || !/^[0-9a-f]{64}$/.test(rule.sha256)) {
      return unverified('Invalid expected outcome or digest');
    }
  } catch {
    return unverified('Missing, unsafe or malformed expectation');
  }

  try {
    const bytes = readLocal(root, result);
    if (createHash('sha256').update(bytes).digest('hex') !== rule.sha256) {
      return unverified('Receipt digest mismatch');
    }
    const receipt = parse(bytes, 'truthstar-result-v1', ['result']);
    for (const key of identity) {
      if (receipt[key] !== rule[key]) return unverified('Mismatched ' + key);
    }
    if (receipt.result === rule.expected)
      return { verdict: 'pass', reason: 'Receipt reports pass' };
    if (receipt.result === 'fail') return { verdict: 'fail', reason: 'Receipt reports fail' };
    return unverified('Unknown check result');
  } catch {
    return unverified('Missing, unsafe or malformed result');
  }
}

export const evidenceCommand = new Command('evidence')
  .description('Compare a local check receipt to an independently pinned expectation (read only)')
  .requiredOption('--expect <file>', 'project-relative truthstar-expect-v1 JSON')
  .requiredOption('--result <file>', 'project-relative truthstar-result-v1 JSON')
  .action((options: { expect: string; result: string }) => {
    const outcome = verifyEvidence(process.cwd(), options.expect, options.result);
    console.log(JSON.stringify(outcome));
    process.exitCode = { pass: 0, fail: 1, unverified: 2 }[outcome.verdict];
  });
