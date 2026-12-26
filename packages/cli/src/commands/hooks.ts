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
    }).trim();
  } catch {
    return undefined;
  }
}

const stripBlock = (content: string): string =>
  content.replace(new RegExp(`\\n*${BEGIN}[\\s\\S]*?${END}\\n*`, 'g'), '\n');

// Check both destinations before changing either one. Refuse linked hook files and parents.
function checkDestination(root: string, file: string, writing = true) {
  let checkedWritable = !writing;
  for (let part = file; part !== root; part = path.dirname(part)) {
    const st = lstatSync(part, { throwIfNoEntry: false });
    if (!st) continue;
    const local = part === file ? st.isFile() && st.nlink === 1 : st.isDirectory();
    if (!local) throw new Error('Use local hook files and ordinary directories.');
    if (!checkedWritable) {
      accessSync(part, constants.W_OK);
      checkedWritable = true;
    }
  }
}

function precommitPath(gitRoot: string): string {
  const file = path.join(gitRoot, '.git', 'hooks', 'pre-commit');
  const active = execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim();
  if (path.resolve(gitRoot, active) !== file) {
    throw new Error('Custom hook directories and shared worktree hooks require manual setup.');
  }
  checkDestination(gitRoot, file);
  return file;
}

function installPrecommit(hookPath: string, pin?: string) {
  const prior = existsSync(hookPath) ? readFileSync(hookPath, 'utf-8') : '#!/bin/sh\n';
  if (!pin && prior.includes(BEGIN) && prior.includes('nsb check --staged --policy-revision ')) {
    throw new Error('Existing policy pin. Supply a reviewed revision or uninstall first.');
  }
  let content = stripBlock(prior);
  if (!content.startsWith('#!')) content = `#!/bin/sh\n${content}`;
  if (pin) {
    // Run before any early success exit in a user hook. Never inject shell into another language.
    if (!/^#!\s*(?:\/bin\/(?:ba)?sh|\/usr\/bin\/env (?:ba)?sh)\s*$/.test(content.split('\n')[0])) {
      throw new Error('A pinned pre-commit hook requires a sh or bash script.');
    }
    const block = PRECOMMIT_BLOCK.replace('--staged', `--staged --policy-revision ${pin}`);
    content = content.replace(/^[^\n]*/, (line) => line + '\n' + block);
  } else {
    content = `${content.replace(/\n*$/, '\n')}${PRECOMMIT_BLOCK}\n`;
  }
  mkdirSync(path.dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, content, 'utf-8');
  chmodSync(hookPath, 0o755);
}

function removePrecommit(gitRoot: string): boolean {
  const hookPath = path.join(gitRoot, '.git', 'hooks', 'pre-commit');
  if (!existsSync(hookPath)) return false;
  const content = readFileSync(hookPath, 'utf-8');
  if (!content.includes(BEGIN)) return false;
  const stripped = stripBlock(content).trim();
  writeFileSync(
    hookPath,
    stripped === '#!/bin/sh' || stripped === '' ? '#!/bin/sh\n' : `${stripped}\n`,
    'utf-8',
  );
  return true;
}

function precommitInstalled(gitRoot: string): boolean {
  const hookPath = path.join(gitRoot, '.git', 'hooks', 'pre-commit');
  checkDestination(gitRoot, hookPath, false);
  return existsSync(hookPath) && readFileSync(hookPath, 'utf-8').includes(BEGIN);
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
    throw new Error('Invalid .claude/settings.json');
  }
  return settings;
}

function isManaged(command: unknown): boolean {
  return (
    command === CLAUDE_HOOK_CMD ||
    (typeof command === 'string' &&
      command.startsWith(CLAUDE_HOOK_CMD) &&
      /^ --policy-revision [a-f0-9]{64} \|\| exit 2$/.test(command.slice(CLAUDE_HOOK_CMD.length)))
  );
}

function removeManaged(settings: ClaudeSettings): boolean {
  let removed = false;
  if (!settings.hooks?.PreToolUse) return false;
  settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter((entry) => {
    const hooks = entry.hooks ?? [];
    const rest = hooks.filter((h) => !isManaged(h.command));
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
    if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('Expected a lowercase SHA-256 revision.');
    if (gitRoot && gitRoot !== root) throw new Error('Install pinned hooks at the project root.');
    // The only interpolated value must match a freshly computed, lowercase hex digest.
    const policy = loadEffectivePolicy(root, {
      builtInAnchors: getBuiltInAnchors(),
      expectedPolicyRevision: pin,
    });
    if (policy.policyRevision !== pin) throw new Error('Policy revision mismatch.');
  }
  const file = claudeSettingsPath(root);
  checkDestination(root, file);
  const settings = readSettings(file);
  const entries = settings.hooks?.PreToolUse ?? [];
  if (
    !pin &&
    entries.some((e) => e.hooks?.some((h) => isManaged(h.command) && h.command !== CLAUDE_HOOK_CMD))
  ) {
    throw new Error('Existing policy pin. Supply a reviewed revision or uninstall first.');
  }
  removeManaged(settings);
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  const command = pin ? `${CLAUDE_HOOK_CMD} --policy-revision ${pin} || exit 2` : CLAUDE_HOOK_CMD;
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
  const root = process.cwd();
  const gitRoot = gitTopLevel(root);
  if (action === 'install') return install(root, gitRoot, pin);
  if (pin !== undefined) throw new Error('--policy-revision applies only to hooks install.');
  const file = claudeSettingsPath(root);
  checkDestination(root, file, action === 'uninstall');
  const settings = readSettings(file);
  if (action === 'uninstall') {
    if (gitRoot) precommitPath(gitRoot);
    const a = gitRoot ? removePrecommit(gitRoot) : false;
    const b = removeManaged(settings);
    if (b) saveSettings(file, settings);
    if (a) log.success('Removed git pre-commit block.');
    if (b) log.success('Removed Claude Code PreToolUse hook.');
    if (!a && !b) log.info('No NBCLI-managed hooks were installed.');
    return;
  }
  if (action !== 'status') throw new Error('Expected install, uninstall or status.');
  const claude = settings.hooks?.PreToolUse?.some((entry) =>
    entry.hooks?.some((h) => isManaged(h.command)),
  );
  const git = gitRoot ? precommitInstalled(gitRoot) : false;
  log.subheader('Enforcement hooks');
  const mark = (on: boolean) =>
    on ? colors.success(`${icons.success} installed`) : colors.muted(`${icons.dot} not installed`);
  log.keyValue('git pre-commit', `${mark(git)}${gitRoot ? '' : ' (not a git repo)'}`);
  log.keyValue('Claude PreToolUse', mark(Boolean(claude)));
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
          : error instanceof Error && !('code' in error) && !(error instanceof SyntaxError)
            ? error.message
            : 'Check local hook paths, permissions and .claude/settings.json.';
      log.error(`Hook setup failed. ${reason}`);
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
