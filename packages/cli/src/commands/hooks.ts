import { getBuiltInAnchors } from '@nsb/anchors';
import { loadEffectivePolicy, PolicyLoadError } from '@nsb/core';
import { Command } from 'commander';
import path from 'path';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { execFileSync, execSync } from 'child_process';
import { log } from '../utils/logger';
import { printMini } from '../utils/banner';
import { colors, icons } from '../utils/theme';

const BEGIN = '# >>> nbcli managed >>>';
const END = '# <<< nbcli managed <<<';
// Both hooks fail CLOSED: if `nsb` is not on PATH they BLOCK rather than silently allow.
const PRECOMMIT_BLOCK = `${BEGIN}\ncommand -v nsb >/dev/null 2>&1 || { echo "NBCLI: nsb not on PATH - blocking commit (npm i -g @nsb/cli)" >&2; exit 1; }\nnsb check --staged || exit 1\n${END}`;
const CLAUDE_HOOK_CMD =
  'command -v nsb >/dev/null 2>&1 || { echo "NBCLI: nsb not on PATH - blocking edit (npm i -g @nsb/cli)" >&2; exit 2; }; nsb check --hook';
// Inspect these tool events. Shell parsing can only check the patterns recognized by check.
const HOOK_MATCHER = 'Write|Edit|MultiEdit|NotebookEdit|Bash';

// Only messages from our own validation may be shown verbatim. Never echo a
// parser excerpt, filesystem path or failed command from an unexpected error.
class HookSetupError extends Error {}

const PIN_REQUIRED = 'Existing policy pin. Supply a reviewed revision or uninstall first.';

function nsbResolvable(): boolean {
  try {
    execSync(process.platform === 'win32' ? 'where nsb' : 'command -v nsb', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

interface ClaudeHookEntry {
  matcher?: string;
  hooks?: Array<{ type: string; command: string }>;
}
interface ClaudeSettings {
  hooks?: { PreToolUse?: ClaudeHookEntry[] } & Record<string, unknown>;
  [key: string]: unknown;
}

function gitTopLevel(root: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return undefined;
  }
}

type Installation = 'standalone' | 'pinned';

function pinIn(command: string): string | undefined {
  return command.match(/--policy-revision ([a-f0-9]{64}) /)?.[1];
}

function managedBlock(pin?: string): string {
  return pin
    ? PRECOMMIT_BLOCK.replace('--staged', '--staged --policy-revision ' + pin)
    : PRECOMMIT_BLOCK;
}

// A delimiter alone is not proof of ownership. Refuse edited or ambiguous
// sections and preserve surrounding lines, including user whitespace.
function parseBlock(content: string): { remaining: string; kind?: Installation } {
  const lines = content.split('\n');
  const first = lines.indexOf(BEGIN);
  const last = lines.indexOf(END);
  if (first < 0 && last < 0) return { remaining: content };
  const block = lines.slice(first, last + 1).join('\n');
  const pin = pinIn(block);
  if (
    first < 0 ||
    last < first ||
    first !== lines.lastIndexOf(BEGIN) ||
    last !== lines.lastIndexOf(END) ||
    block !== managedBlock(pin)
  ) {
    throw new HookSetupError('Review the changed or incomplete NBCLI pre-commit block manually.');
  }
  lines.splice(first, last - first + 1);
  return { remaining: lines.join('\n'), kind: pin ? 'pinned' : 'standalone' };
}

function stripBlock(content: string): string {
  return parseBlock(content).remaining;
}

// Check both destinations before changing either one. Refuse linked hook files and parents.
function checkDestination(root: string, file: string, writing = true) {
  let checkedWritable = !writing;
  for (let part = file; part !== root; part = path.dirname(part)) {
    const st = lstatSync(part, { throwIfNoEntry: false });
    if (!st) continue;
    const local = part === file ? st.isFile() && st.nlink === 1 : st.isDirectory();
    if (!local) throw new HookSetupError('Use local hook files and ordinary directories.');
    if (!checkedWritable) {
      accessSync(part, constants.W_OK);
      checkedWritable = true;
    }
  }
  if (!checkedWritable) accessSync(root, constants.W_OK);
}

function precommitPath(gitRoot: string, writing = true): string {
  const file = path.join(gitRoot, '.git', 'hooks', 'pre-commit');
  const active = execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim();
  if (path.resolve(gitRoot, active) !== file) {
    throw new HookSetupError(
      'Custom hook directories and shared worktree hooks require manual setup.',
    );
  }
  checkDestination(gitRoot, file, writing);
  return file;
}

function installPrecommit(hookPath: string, pin?: string) {
  const prior = existsSync(hookPath) ? readFileSync(hookPath, 'utf-8') : '#!/bin/sh\n';
  const { remaining, kind } = parseBlock(prior);
  if (!pin && kind === 'pinned') throw new HookSetupError(PIN_REQUIRED);
  let content = remaining;
  if (!content.startsWith('#!')) content = `#!/bin/sh\n${content}`;
  // Do not inject a shell command into a script written in a different language.
  if (!/^#!\s*(?:\/bin\/(?:ba)?sh|\/usr\/bin\/env (?:ba)?sh)\s*$/.test(content.split('\n')[0])) {
    throw new HookSetupError('Automatic pre-commit setup requires a sh or bash script.');
  }
  if (pin) {
    // Ensure a user hook with an early successful exit cannot skip the pin.
    content = content.replace(/^[^\n]*/, (line) => line + '\n' + managedBlock(pin));
  } else {
    const separator = content.endsWith('\n') ? '' : '\n';
    content += separator + PRECOMMIT_BLOCK + '\n';
  }
  mkdirSync(path.dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, content, 'utf-8');
  // Keep private hooks private. Only the owner needs execute permission.
  const permissions = lstatSync(hookPath).mode & 0o777;
  chmodSync(hookPath, permissions | 0o100);
}

function removePrecommit(hookPath: string): boolean {
  if (!existsSync(hookPath)) return false;
  const content = readFileSync(hookPath, 'utf-8');
  const stripped = stripBlock(content);
  if (stripped === content) return false;
  writeFileSync(hookPath, stripped || '#!/bin/sh\n', 'utf-8');
  return true;
}

function precommitKind(gitRoot: string): Installation | undefined {
  const hookPath = precommitPath(gitRoot, false);
  if (!existsSync(hookPath)) return undefined;
  return parseBlock(readFileSync(hookPath, 'utf-8')).kind;
}

// ---- Claude Code PreToolUse hook ----
function claudeSettingsPath(root: string): string {
  return path.join(root, '.claude', 'settings.json');
}

function readSettings(file: string): ClaudeSettings {
  if (!existsSync(file)) return {};
  const settings = JSON.parse(readFileSync(file, 'utf-8')) as ClaudeSettings;
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value);
  const entries = settings?.hooks?.PreToolUse;
  if (
    !record(settings) ||
    (settings.hooks !== undefined && !record(settings.hooks)) ||
    (entries !== undefined &&
      (!Array.isArray(entries) ||
        entries.some(
          (e) => !record(e) || !Array.isArray(e.hooks) || e.hooks.some((h) => !record(h)),
        )))
  ) {
    throw new HookSetupError('Invalid .claude/settings.json');
  }
  return settings;
}

function editorCommand(pin?: string): string {
  return pin ? `${CLAUDE_HOOK_CMD} --policy-revision ${pin} || exit 2` : CLAUDE_HOOK_CMD;
}

function editorKind(command: unknown): Installation | undefined {
  if (command === CLAUDE_HOOK_CMD) return 'standalone';
  if (typeof command !== 'string') return undefined;
  const pin = pinIn(command);
  return pin && command === editorCommand(pin) ? 'pinned' : undefined;
}

function editorInstallations(settings: ClaudeSettings): Set<Installation> {
  const kinds = new Set<Installation>();
  for (const entry of settings.hooks?.PreToolUse ?? []) {
    for (const hook of entry.hooks ?? []) {
      const kind = editorKind(hook.command);
      if (kind) kinds.add(kind);
    }
  }
  return kinds;
}

function removeManaged(settings: ClaudeSettings): boolean {
  let removed = false;
  if (!settings.hooks?.PreToolUse) return false;
  settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter((entry) => {
    const hooks = entry.hooks ?? [];
    const rest = hooks.filter((h) => !editorKind(h.command));
    if (rest.length === hooks.length) return true;
    removed = true;
    entry.hooks = rest;
    return rest.length > 0;
  });
  return removed;
}

function saveSettings(file: string, settings: ClaudeSettings) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf-8');
}

function install(root: string, gitRoot: string | undefined, pin?: string) {
  if (pin !== undefined) {
    if (gitRoot && gitRoot !== root)
      throw new HookSetupError('Install pinned hooks at the project root.');
    // The only interpolated value must match a freshly computed, lowercase hex digest.
    loadEffectivePolicy(root, {
      builtInAnchors: getBuiltInAnchors(),
      expectedPolicyRevision: pin,
    });
  }
  const file = claudeSettingsPath(root);
  checkDestination(root, file);
  const settings = readSettings(file);
  if (!pin && editorInstallations(settings).has('pinned')) throw new HookSetupError(PIN_REQUIRED);
  removeManaged(settings);
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const command = editorCommand(pin);
  settings.hooks.PreToolUse.push({ matcher: HOOK_MATCHER, hooks: [{ type: 'command', command }] });
  if (gitRoot) installPrecommit(precommitPath(gitRoot), pin);
  saveSettings(file, settings);
  if (gitRoot) log.success('Installed git pre-commit check.');
  else log.warn('Not a git repo — skipped pre-commit hook.');
  log.success('Installed Claude Code PreToolUse check.');
  if (pin) log.info(`Required policy revision: ${pin}`);
  log.info('Check the commands in your host. Effective blocking depends on the host and profile.');
  if (!nsbResolvable())
    log.warn('nsb is missing on PATH. Installed commands block until it is available.');
}

function manage(action: string, pin?: string) {
  if (!['install', 'uninstall', 'status'].includes(action))
    throw new HookSetupError('Expected install, uninstall or status.');
  const root = process.cwd();
  const gitRoot = gitTopLevel(root);
  if (action === 'install') return install(root, gitRoot, pin);
  if (pin !== undefined)
    throw new HookSetupError('--policy-revision applies only to hooks install.');
  const file = claudeSettingsPath(root);
  checkDestination(root, file, action === 'uninstall');
  const settings = readSettings(file);
  if (action === 'uninstall') {
    const gitRemoved = gitRoot ? removePrecommit(precommitPath(gitRoot)) : false;
    const editorRemoved = removeManaged(settings);
    if (editorRemoved) saveSettings(file, settings);
    if (gitRemoved) log.success('Removed git pre-commit block.');
    if (editorRemoved) log.success('Removed Claude Code PreToolUse hook.');
    if (!gitRemoved && !editorRemoved) log.info('No NBCLI-managed hooks were installed.');
    return;
  }
  showHookStatus(gitRoot, settings);
}

function showHookStatus(gitRoot: string | undefined, settings: ClaudeSettings) {
  const git = gitRoot ? precommitKind(gitRoot) : undefined;
  const claude = editorInstallations(settings);
  const mark = (kinds: Installation[]) =>
    kinds.length
      ? colors.success(`${icons.success} installed (${kinds.join(', ')})`)
      : colors.muted(`${icons.dot} not installed`);
  log.subheader('Enforcement hooks');
  const gitStatus = mark(git ? [git] : []);
  log.keyValue('git pre-commit', `${gitStatus}${gitRoot ? '' : ' (not a git repo)'}`);
  log.keyValue('Claude PreToolUse', mark([...claude]));
  log.keyValue(
    'nsb on PATH',
    nsbResolvable() ? colors.success('yes') : colors.warning('no (hooks fail closed)'),
  );
}

export const hooksCommand = new Command('hooks')
  .description('Install/remove enforcement hooks (git pre-commit + Claude Code PreToolUse)')
  .argument('[action]', 'install | uninstall | status', 'status')
  .option('--policy-revision <sha256>', 'install both checks with the reviewed project revision')
  .action((action: string, options) => {
    printMini();
    try {
      manage(action, options.policyRevision);
    } catch (error) {
      const reason =
        error instanceof PolicyLoadError
          ? error.code
          : error instanceof HookSetupError
            ? error.message
            : 'Check local hook paths, permissions and .claude/settings.json.';
      log.error(`Hook command failed. ${reason}`);
      process.exitCode = 1;
    }
  });

// Exported for tests.
export const __internals = {
  BEGIN,
  END,
  PRECOMMIT_BLOCK,
  CLAUDE_HOOK_CMD,
  HOOK_MATCHER,
  stripBlock,
};
