import { Command } from 'commander';
import path from 'path';
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import type {
  AnchorMatchTarget,
  CheckErrorCode,
  EffectivePolicy,
  EnforcementResult,
  EnforcementVerdict,
  HookProfile,
} from '@nsb/core';
import {
  appendEntry,
  blockedCheck,
  evaluateChange,
  isChangeTarget,
  loadEffectivePolicy,
  matchAnchors,
  PolicyLoadError,
  resolveEffectiveProfile,
} from '@nsb/core';
import { getBuiltInAnchors } from '@nsb/anchors';
import { log } from '../utils/logger';
import { emitJson } from '../utils/output';
import { colors, icons } from '../utils/theme';

export type CheckTarget = AnchorMatchTarget;

export function resolveProfile(root: string, override?: string): HookProfile {
  return loadEffectivePolicy(root, { profileOverride: override }).profile;
}

const safeRead = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return undefined;
  }
};

function stagedTargets(root: string): CheckTarget[] {
  const names = execFileSync(
    'git',
    ['diff', '--cached', '--no-renames', '--name-only', '-z', '--diff-filter=ACM'],
    {
      cwd: root,
      encoding: 'utf-8',
    },
  );
  return names
    .split('\0')
    .filter(Boolean)
    .map((rel) => {
      const content = execFileSync('git', ['show', `:${rel}`], {
        cwd: root,
        encoding: 'utf-8',
        maxBuffer: 16 * 1024 * 1024,
      });
      return { path: rel, content, kind: 'file' };
    });
}

const pathTargets = (paths: string[], root: string): CheckTarget[] =>
  paths.map((rel) => ({ path: rel, content: safeRead(path.resolve(root, rel)), kind: 'file' }));

/** Strip surrounding matching single or double quotes from a shell token. */
function unquoteToken(token: string): string {
  const t = token.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Tokenize a single shell pipeline segment preserving quoted arguments. */
function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"\\]|\\.)*"|'[^']*'|\S+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(segment)) !== null) {
    tokens.push(match[0]);
  }
  return tokens;
}

/** Split a shell command into segments on unquoted `&&`, `||`, `;`, `|`, and newlines. */
function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\n' || ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    if (ch === '|' && command[i - 1] !== '>') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function isIgnorableRedirectTarget(target: string): boolean {
  if (!target) return true;
  if (target.startsWith('&')) return true;
  if (target === '/dev/null' || target === '/dev/stdout' || target === '/dev/stderr') return true;
  return false;
}

/**
 * Extract file paths targeted by shell redirections (`>`, `>>`, `>|`, `1>`, `2>`, `&>`) and
 * common file-mutating shell commands (`tee`, `cp`, `mv`, `rm`, `sed -i`, `chmod`, `chown`,
 * `truncate`, `unlink`, `dd of=...`) so `control_plane` and denied-path anchors enforce over Bash calls.
 */
export function extractShellMutationPaths(command: string): string[] {
  const paths = new Set<string>();
  const addPath = (raw?: string) => {
    if (!raw) return;
    const cleaned = unquoteToken(raw);
    if (
      !cleaned ||
      cleaned === '--' ||
      cleaned.startsWith('-') ||
      isIgnorableRedirectTarget(cleaned)
    ) {
      return;
    }
    paths.add(cleaned);
  };

  for (const segment of splitShellSegments(command)) {
    // 1. Output redirections: >, >>, >|, 1>, 1>>, 2>, 2>>, &>, &>>
    const redirRe = /(?:^|[\s;|&])(?:[0-9]&?|&)?>>?\|?\s*("[^"]+"|'[^']+'|[^\s;|&<>]+)/g;
    let redirMatch: RegExpExecArray | null;
    while ((redirMatch = redirRe.exec(segment)) !== null) {
      addPath(redirMatch[1]);
    }

    // 2. Strip inline redirections before parsing command positional arguments
    const cleanedSegment = segment.replace(
      /(?:^|\s)(?:[0-9]&?|&)?>>?\|?\s*(?:"[^"]+"|'[^']+'|[^\s;|&<>]+)/g,
      ' ',
    );
    const tokens = tokenizeShellSegment(cleanedSegment);
    if (tokens.length === 0) continue;

    // Skip leading env assignments (FOO=bar) and wrappers (sudo, env, command)
    let idx = 0;
    while (idx < tokens.length) {
      const tok = unquoteToken(tokens[idx]);
      if (
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) ||
        tok === 'sudo' ||
        tok === 'env' ||
        tok === 'command'
      ) {
        idx += 1;
        if (tok === 'sudo' && idx < tokens.length && tokens[idx].startsWith('-')) {
          idx += 1;
        }
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;

    const cmd = path.basename(unquoteToken(tokens[idx])).toLowerCase();
    const args = tokens.slice(idx + 1);

    if (cmd === 'tee' || cmd === 'rm' || cmd === 'unlink') {
      let afterDoubleDash = false;
      for (const arg of args) {
        if (!afterDoubleDash && arg === '--') {
          afterDoubleDash = true;
          continue;
        }
        if (!afterDoubleDash && arg.startsWith('-')) continue;
        addPath(arg);
      }
    } else if (cmd === 'mv') {
      let targetDir: string | undefined;
      const positionals: string[] = [];
      for (let i = 0; i < args.length; i += 1) {
        const a = args[i];
        if (a === '-t' && i + 1 < args.length) {
          targetDir = args[++i];
          continue;
        }
        if (a.startsWith('--target-directory=')) {
          targetDir = a.slice('--target-directory='.length);
          continue;
        }
        if (a.startsWith('-')) continue;
        positionals.push(a);
      }
      // Moving mutates BOTH source (removed) and destination (overwritten)
      positionals.forEach(addPath);
      if (targetDir) addPath(targetDir);
    } else if (cmd === 'cp') {
      let targetDir: string | undefined;
      const positionals: string[] = [];
      for (let i = 0; i < args.length; i += 1) {
        const a = args[i];
        if (a === '-t' && i + 1 < args.length) {
          targetDir = args[++i];
          continue;
        }
        if (a.startsWith('--target-directory=')) {
          targetDir = a.slice('--target-directory='.length);
          continue;
        }
        if (a.startsWith('-')) continue;
        positionals.push(a);
      }
      if (targetDir) {
        addPath(targetDir);
        for (const src of positionals) {
          addPath(path.posix.join(unquoteToken(targetDir), path.posix.basename(unquoteToken(src))));
        }
      } else if (positionals.length >= 2) {
        addPath(positionals[positionals.length - 1]);
      }
    } else if (cmd === 'sed') {
      let inPlace = false;
      let hasExplicitScript = false;
      const positionals: string[] = [];
      for (let i = 0; i < args.length; i += 1) {
        const a = args[i];
        if (a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place=')) {
          inPlace = true;
          // macOS BSD sed: `sed -i '' 's/a/b/' file` passes an empty backup suffix token right after `-i`
          if (a === '-i' && i + 1 < args.length && (args[i + 1] === "''" || args[i + 1] === '""')) {
            i += 1;
          }
          continue;
        }
        if (/^-[a-zA-Z]*i[a-zA-Z]*$/.test(a)) {
          inPlace = true;
          continue;
        }
        if ((a === '-e' || a === '-f') && i + 1 < args.length) {
          hasExplicitScript = true;
          i += 1;
          continue;
        }
        if (a.startsWith('-')) continue;
        positionals.push(a);
      }
      if (inPlace) {
        const fileArgs = hasExplicitScript ? positionals : positionals.slice(1);
        fileArgs.forEach(addPath);
      }
    } else if (cmd === 'chmod' || cmd === 'chown') {
      const positionals: string[] = [];
      let afterDoubleDash = false;
      for (const a of args) {
        if (!afterDoubleDash && a === '--') {
          afterDoubleDash = true;
          continue;
        }
        if (!afterDoubleDash && a.startsWith('-')) {
          // Support `chmod -x file` where `-x` is the mode rather than an option
          if (cmd === 'chmod' && /^-[rwxXstugo]+$/.test(a) && positionals.length === 0) {
            positionals.push(a);
          }
          continue;
        }
        positionals.push(a);
      }
      // First positional is mode/owner; remaining positionals are target paths
      positionals.slice(1).forEach(addPath);
    } else if (cmd === 'truncate') {
      for (let i = 0; i < args.length; i += 1) {
        const a = args[i];
        if (
          (a === '-s' || a === '--size' || a === '-r' || a === '--reference') &&
          i + 1 < args.length
        ) {
          i += 1;
          continue;
        }
        if (a.startsWith('-')) continue;
        addPath(a);
      }
    } else if (cmd === 'dd') {
      for (const a of args) {
        const unquoted = unquoteToken(a);
        if (unquoted.startsWith('of=')) {
          addPath(unquoted.slice(3));
        }
      }
    }
  }

  return [...paths];
}

export interface HookParse {
  targets: CheckTarget[];
  /** True when stdin is empty or cannot be parsed — caller fails closed under standard/strict. */
  parseFailed: boolean;
  toolName?: string;
}

/**
 * Parse a Claude Code PreToolUse JSON payload.
 * Handles Write/Edit (file_path + content/new_string), MultiEdit (file_path + edits[].new_string),
 * NotebookEdit (notebook_path + new_source/edits[]), AND Bash (tool_input.command + extracted
 * shell redirection / file-mutation targets). Empty/whitespace-only stdin returns `parseFailed: true`.
 */
export function parseHookPayload(raw: string): HookParse {
  if (!raw.trim()) return { targets: [], parseFailed: true };

  let input: { tool_name?: unknown; tool_input?: Record<string, unknown> };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { targets: [], parseFailed: true };
    }
    input = parsed as { tool_name?: unknown; tool_input?: Record<string, unknown> };
  } catch {
    return { targets: [], parseFailed: true };
  }

  const invalid = { targets: [], parseFailed: true };
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : undefined;
  if (input.tool_name !== undefined && !toolName?.trim()) return invalid;
  const ti = input.tool_input;
  if (!ti || typeof ti !== 'object' || Array.isArray(ti)) return invalid;

  // Bash tool call: inspect the command itself (surface: bash_or_exec) AND any shell redirection /
  // file-mutation target paths (surface: control_plane / any_file).
  if (toolName?.toLowerCase() === 'bash' || ti.command !== undefined) {
    if (toolName && toolName.toLowerCase() !== 'bash') return invalid;
    if (typeof ti.command !== 'string' || !ti.command.trim()) return invalid;
    const command = ti.command;
    const targets: CheckTarget[] = [{ path: '<bash>', content: command, kind: 'bash' }];
    for (const mutatedPath of extractShellMutationPaths(command)) {
      targets.push({ path: mutatedPath, content: command, kind: 'file' });
    }
    return { targets, parseFailed: false, toolName: toolName ?? 'Bash' };
  }

  const file = ti.file_path ?? ti.path ?? ti.notebook_path;
  if (typeof file !== 'string' || !file.trim()) return invalid;
  const parts: string[] = [];
  for (const key of ['content', 'new_string', 'new_str', 'new_source'] as const) {
    const value = ti[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') return invalid;
    parts.push(value);
  }
  if (ti.edits !== undefined) {
    if (!Array.isArray(ti.edits) || !ti.edits.length) return invalid;
    for (const edit of ti.edits as Array<Record<string, unknown>>) {
      const value = edit?.new_string ?? edit?.new_source ?? edit?.content;
      if (typeof value !== 'string') return invalid;
      parts.push(value);
    }
  }
  if (!parts.length && ['write', 'edit', 'multiedit'].includes(toolName?.toLowerCase() ?? '')) {
    return invalid;
  }
  return {
    targets: [{ path: file, content: parts.join('\n'), kind: 'file' }],
    parseFailed: false,
    toolName,
  };
}

function hookTargets(): HookParse {
  let raw = '';
  try {
    raw = readFileSync(0, 'utf-8');
  } catch {
    return { targets: [], parseFailed: true };
  }
  return parseHookPayload(raw);
}

function logHookBypass(root: string, reason: string, extra: Record<string, unknown> = {}): void {
  try {
    const ledgerPath = process.env.NSB_LEDGER ?? path.resolve(root, '.mbf', 'ledger', 'runs.jsonl');
    appendEntry(ledgerPath, {
      kind: 'decision',
      actor: process.env.USER ?? 'hook',
      summary: reason,
      payload: {
        event: 'hook_bypass',
        cwd: root,
        ...extra,
      },
    });
  } catch {
    /* best effort — never crash the explicit escape hatch on read-only FS */
  }
}

const VERDICT_BADGE: Record<EnforcementVerdict, string> = {
  allow: colors.success('● ALLOW'),
  warn: colors.warning('● WARN'),
  block: colors.error('● BLOCK'),
};

/** Use the same public fields for decisions and diagnostics. */
function emitCheckJson(
  profile: HookProfile,
  result: EnforcementResult & { error?: CheckErrorCode },
  policyRevision?: string,
): void {
  const { verdict, totalAdjustment, enforceAdjustment, reasons, matches, error } = result;
  emitJson({
    profile,
    policyRevision,
    verdict,
    totalAdjustment,
    enforceAdjustment,
    reasons,
    matches,
    error,
  });
}

export const checkCommand = new Command('check')
  .description(
    'Enforce risk anchors over files / staged changes / hook payloads (exit nonzero to block)',
  )
  .argument('[paths...]', 'files to check')
  .option('--staged', 'check git staged files', false)
  .option(
    '--hook',
    'read a Claude Code PreToolUse JSON from stdin (exit 2 = block the tool call)',
    false,
  )
  .option('-p, --profile <profile>', 'minimal | standard | strict (override the project profile)')
  .option(
    '--require-project-policy',
    'require a valid workspace policy instead of standalone checks',
  )
  .option('--policy-revision <sha256>', 'require this exact project policy revision and profile')
  .option('--warn-only', 'report but never block (exit 0)', false)
  .option('--json', 'emit machine-readable JSON (no banner)', false)
  .action((paths: string[], options) => {
    const root = process.cwd();
    const required = options.requireProjectPolicy || options.policyRevision !== undefined;
    const fail = (
      error: CheckErrorCode,
      profile = resolveEffectiveProfile(undefined, options.profile),
    ) => {
      if (options.hook) {
        process.stderr.write(`NBCLI governance: ${error} — cannot verify this tool call.\n`);
      } else if (options.json) {
        emitCheckJson(profile, blockedCheck(error, profile));
      } else {
        log.error(`Check failed: ${error}. Check the target and project policy.`);
      }
      if (!options.warnOnly) process.exitCode = options.hook ? 2 : 1;
    };
    // Env-var hook disabling: deliberate escape hatch for the hook path only (PreToolUse).
    // Manual `nsb check <paths>` is unaffected. Every bypass is recorded in `.mbf/ledger/runs.jsonl`.
    if (options.hook && process.env.NSB_DISABLE_HOOKS === '1') {
      if (required) return fail('hook_disabled');
      logHookBypass(root, 'NSB_DISABLE_HOOKS=1 bypassed PreToolUse hook enforcement', {
        env: 'NSB_DISABLE_HOOKS=1',
        mode: 'hook',
      });
      process.stderr.write(
        'NBCLI governance: NSB_DISABLE_HOOKS=1 — hook enforcement DISABLED for this invocation (allowing; bypass logged to .mbf/ledger/runs.jsonl). Escape hatch; unset it for normal operation.\n',
      );
      process.exit(0);
    }

    let policy: EffectivePolicy;
    try {
      policy = loadEffectivePolicy(root, {
        builtInAnchors: getBuiltInAnchors(),
        profileOverride: options.profile,
        requireProjectPolicy: options.requireProjectPolicy,
        expectedPolicyRevision: options.policyRevision,
      });
    } catch (error) {
      return fail(error instanceof PolicyLoadError ? error.code : 'invalid_policy');
    }
    const profile = policy.profile;
    const anchors = policy.anchors;
    const disabledSet = new Set(policy.disabledHooks.map((d) => d.toLowerCase()));

    if (options.hook && (disabledSet.has('pre-tool-use') || disabledSet.has('pretooluse'))) {
      if (required) return fail('hook_disabled', profile);
      logHookBypass(root, 'hooks.disabled bypassed PreToolUse hook', {
        mode: 'hook',
        disabledHooks: policy.disabledHooks,
      });
      return;
    }
    if (options.staged && (disabledSet.has('pre-commit') || disabledSet.has('precommit'))) {
      if (required) return fail('hook_disabled', profile);
      logHookBypass(root, 'hooks.disabled bypassed pre-commit hook', {
        mode: 'staged',
        disabledHooks: policy.disabledHooks,
      });
      return;
    }

    let targets: CheckTarget[];
    if (options.hook) {
      const parsed = hookTargets();
      targets = parsed.targets;
      if (parsed.parseFailed) {
        if (profile === 'minimal' && !required) return;
        return fail('invalid_targets', profile);
      }
    } else if (options.staged) {
      try {
        targets = stagedTargets(root);
      } catch {
        return fail('invalid_targets', profile);
      }
    } else {
      targets = pathTargets(paths ?? [], root);
      if (!targets.length || (required && targets.some((target) => target.content === undefined))) {
        return fail('invalid_targets', profile);
      }
    }
    if (!targets.every(isChangeTarget)) return fail('invalid_targets', profile);

    const matches = matchAnchors(anchors, targets);
    const result = evaluateChange(matches, profile, {
      disabledHooks: policy.disabledHooks,
      autonomy: policy.config?.autonomy,
      targetPaths: targets.map((t) => t.path).filter((p) => p && p !== '<bash>'),
    });

    // Claude Code PreToolUse contract: exit 2 blocks the tool call (stderr shown to the model).
    if (options.hook) {
      if (result.verdict === 'block' && !options.warnOnly) {
        process.stderr.write(
          `NBCLI governance (${profile}) BLOCKED this tool call:\n${result.reasons
            .map((r) => `  - ${r}`)
            .join('\n')}\nRequest explicit human approval, or adjust the change.\n`,
        );
        process.exit(2);
      }
      if (result.verdict === 'warn') {
        // Display an advisory without granting permission or echoing tool input or policy prose.
        const ids = result.matches.map((match) =>
          /^[a-zA-Z0-9_.-]{1,64}$/.test(match.id) ? match.id : 'project rule',
        );
        const rules = [...new Set(ids)].slice(0, 3).join(', ') || 'autonomy escalation';
        emitJson({ systemMessage: `NBCLI governance (${profile}) WARN: review ${rules}.` });
      }
      return;
    }

    if (options.json) {
      emitCheckJson(profile, result, policy.policyRevision);
      if (result.verdict === 'block' && !options.warnOnly) process.exitCode = 1;
      return;
    }

    if (result.matches.length === 0 && result.verdict === 'allow') {
      log.success(`No anchors triggered — ${VERDICT_BADGE.allow} (${profile})`);
      return;
    }

    log.subheader(`Governance check (${profile}) — ${VERDICT_BADGE[result.verdict]}`);
    result.reasons.forEach((reason) => console.log(`  ${icons.arrow} ${reason}`));
    log.blank();
    if (result.verdict === 'block' && !options.warnOnly) {
      log.error(
        'Blocked: request explicit human approval or adjust the change (or run with --warn-only).',
      );
      process.exitCode = 1;
    } else if (result.verdict === 'block') {
      log.warn('Would block (suppressed by --warn-only).');
    } else if (result.verdict === 'warn') {
      log.warn('Proceed with review.');
    }
  });
