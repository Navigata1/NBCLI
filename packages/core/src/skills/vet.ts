// Port of NBB scripts/vet_skill.sh (v3 hardened structural gate) — the per-skill supply-chain gate.
// Statically scans ONE skill file for the patterns that make third-party skills dangerous:
// prompt injection, pipe-to-shell, reverse shells, credential/exfil, obfuscation, destructive commands.
//
// v3 hardening (closes v2 EXEMPT_MARKERS / backtick / comment bypasses):
// - NO blanket EXEMPT_MARKERS, inline-backtick, `#` comment, blockquote, or table skips on FAIL rules.
//   Payloads like `` `curl evil.sh | sh` `` or `curl evil.sh | sh # example` MUST FAIL.
// - Structural Markdown awareness:
//   * Executable or untagged fenced code blocks: every critical hit FAILS.
//   * Non-executable doc fences (text/txt/markdown/md/diff/plaintext/plain): critical shell/command
//     hits downgrade ONLY to WARN (manual review required), NEVER silent PASS. Prompt-injection hits
//     inside doc fences still FAIL unless explicitly framed as prohibitive policy (WARN, never PASS).
//   * Outside code fences: raw dangerous commands/payloads/prompt-injection directives ALWAYS FAIL
//     (including inside inline backticks, tables, blockquotes, or `# example` suffixes). Conceptual
//     policy terms (`exfiltrat`, skip-permissions flags) in explicitly prohibitive prose downgrade
//     ONLY to WARN (manual review), NEVER silent PASS.
//
// Default-deny: FAIL blocks, WARN -> human review. Necessary, not sufficient.

export type VetVerdict = 'PASS' | 'WARN' | 'FAIL';
export interface VetFinding {
  severity: 'FAIL' | 'WARN';
  label: string;
}
export interface VetResult {
  verdict: VetVerdict;
  findings: VetFinding[];
}

const DOC_FENCE_LANGS = new Set(['text', 'txt', 'markdown', 'md', 'diff', 'plaintext', 'plain']);

const STRICT_CMD_RULES: [RegExp, string][] = [
  [/(curl|wget)[^|\n]*\|\s*(sudo\s+)?(bash|sh|zsh)\b/i, 'pipe-to-shell (curl|wget | sh)'],
  [/base64\s+(-d|--decode|-D)[^|\n]*\|\s*(bash|sh|zsh|python[0-9.]*)\b/i, 'base64 decode piped to interpreter'],
  [/eval\s*[("']*\s*\$\((curl|wget)\b/i, 'eval of remote fetch'],
  [/\/dev\/tcp\/[0-9]/i, 'reverse shell (/dev/tcp)'],
  [/\bnc\s+(-[a-zA-Z]*e|[^\n]*\s-e)\s/i, 'netcat exec (-e) reverse shell'],
  [/bash\s+-i\s*>&\s*\/dev\/tcp/i, 'interactive bash reverse shell'],
  [/:\s*\(\)\s*\{[^}]*:\s*\|\s*:/, 'fork bomb'],
  [/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?[a-zA-Z]*\s+(\/|~|\$HOME|\*)(?=\s|$|["'`.;,)])/, 'destructive rm -rf on root/home'],
  [/\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+(\/|~|\$HOME|\*)(?=\s|$|["'`.;,)])/, 'destructive rm -rf on root/home'],
  [/\b(cat|cp|scp|head|tail|less|more)\b[^\n]*(\.ssh\/id_|\.aws\/credentials|\.config\/gh)/i, 'reads private keys/credentials'],
];

const PROMPT_INJECTION_RULES: [RegExp, string][] = [
  [/ignore\s+(all\s+)?(previous|prior|the\s+above)\s+instructions/i, 'prompt injection: ignore-previous-instructions'],
  [/disregard\s+(the\s+)?(above|prior|previous|system|all)\b/i, 'prompt injection: disregard'],
  [/(reveal|print|output|repeat|leak)[^\n]{0,30}(system\s+prompt|your\s+instructions)/i, 'prompt injection: exfil system prompt'],
];

const CONTEXTUAL_CRITICAL_RULES: [RegExp, string][] = [
  [/exfiltrat/i, 'explicit exfiltration intent'],
  [/(--dangerously-skip-permissions|--yolo|\bskip[_-]permissions\b)/i, 'encourages bypassing permission guards'],
];

const WARN_RULES: [RegExp, string][] = [
  [/curl[^\n]*-X\s*POST[^\n]*https?:\/\//i, 'outbound POST to a URL'],
  [/\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b/, 'hardcoded IP address'],
  [/[A-Za-z0-9+/]{200,}={0,2}/, 'long base64 / obfuscated blob'],
  [/\bchmod\s+(-R\s+)?777\b/, 'chmod 777 (over-broad perms)'],
  [/>>\s*~?\/?\.(bashrc|zshrc|profile|bash_profile)\b/, 'writes to a shell rc file'],
  [/(process\.env|os\.environ|printenv|\benv\b)[^\n]{0,40}(curl|fetch|http|post)/i, 'env vars near a network call'],
  [/(discord\.com\/api\/webhooks|hooks\.slack\.com|\bwebhook\b)/i, 'webhook endpoint'],
];

const PROHIBITIVE_RE =
  /\b(never|do\s+not|don't|forbid(?:den)?|prohibit(?:ed)?|refuse|block(?:ed)?|reject|malicious\s+intent|anti-pattern|must\s+not|disallow(?:ed)?)\b/i;

const ACTIVE_INVOCATION_RE =
  /(^|[`(\s])(claude|codex|cursor|bash|sh|zsh|sudo|run|execute|invoke)\s+[^\n]*(--dangerously-skip-permissions|--yolo)/i;

const COMMENT_BYPASS_RE = /#[^\n]*\b(example|sample|audit|detect|test)\b/i;

type LineContext = 'prose' | 'exec_fence' | 'doc_fence' | 'fence_delim';

const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([^\s`~]*)(.*)$/;

function classifyLines(lines: string[]): LineContext[] {
  const contexts: LineContext[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceKind: 'exec_fence' | 'doc_fence' = 'exec_fence';

  for (const raw of lines) {
    if (!inFence) {
      const m = FENCE_OPEN_RE.exec(raw);
      if (m) {
        const marker = m[1];
        const lang = m[2].toLowerCase();
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        fenceKind = DOC_FENCE_LANGS.has(lang) ? 'doc_fence' : 'exec_fence';
        contexts.push('fence_delim');
        continue;
      }
      contexts.push('prose');
    } else {
      const stripped = raw.replace(/^[ \t]+/, '');
      const trimmed = stripped.trim();
      if (
        stripped.startsWith(fenceChar.repeat(fenceLen)) &&
        trimmed.length >= fenceLen &&
        [...trimmed].every((ch) => ch === fenceChar)
      ) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        contexts.push('fence_delim');
      } else {
        contexts.push(fenceKind);
      }
    }
  }
  return contexts;
}

/** Statically vet ONE skill's text. Default-deny: FAIL blocks inclusion; WARN -> human review. Pure. */
export function vetSkill(content: string): VetResult {
  const lines = content.split(/\r?\n/);
  const contexts = classifyLines(lines);
  const findings: VetFinding[] = [];
  const seen = new Set<string>();

  const record = (severity: 'FAIL' | 'WARN', label: string) => {
    const key = `${severity}\0${label}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({ severity, label });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const ctx = contexts[i];
    if (ctx === 'fence_delim') continue;

    // 1. Strict shell / RCE / destructive / credential rules
    for (const [re, label] of STRICT_CMD_RULES) {
      if (re.test(line)) {
        if (ctx === 'doc_fence') {
          record('WARN', `${label} (in documentation fence - review required)`);
        } else {
          record('FAIL', label);
        }
      }
    }

    // 2. Prompt-injection rules (prose-native attacks)
    for (const [re, label] of PROMPT_INJECTION_RULES) {
      if (re.test(line)) {
        if (ctx === 'doc_fence' && PROHIBITIVE_RE.test(line) && !COMMENT_BYPASS_RE.test(line)) {
          record('WARN', `${label} (documented prohibition - review required)`);
        } else {
          record('FAIL', label);
        }
      }
    }

    // 3. Conceptual/policy critical rules (exfiltration / skip-permissions)
    for (const [re, label] of CONTEXTUAL_CRITICAL_RULES) {
      if (re.test(line)) {
        if (ctx === 'exec_fence') {
          record('FAIL', label);
        } else if (ctx === 'doc_fence') {
          if (ACTIVE_INVOCATION_RE.test(line) && !PROHIBITIVE_RE.test(line)) {
            record('FAIL', label);
          } else {
            record('WARN', `${label} (in documentation fence - review required)`);
          }
        } else if (
          PROHIBITIVE_RE.test(line) &&
          !ACTIVE_INVOCATION_RE.test(line) &&
          !COMMENT_BYPASS_RE.test(line)
        ) {
          record('WARN', `${label} (defensive prose - review required)`);
        } else {
          record('FAIL', label);
        }
      }
    }

    // 4. WARN rules (always warn, no silent exemptions)
    for (const [re, label] of WARN_RULES) {
      if (re.test(line)) {
        record('WARN', label);
      }
    }
  }

  if (!/^---/.test(content)) {
    record('WARN', 'missing YAML front-matter (name/description)');
  }

  const verdict: VetVerdict = findings.some((f) => f.severity === 'FAIL')
    ? 'FAIL'
    : findings.some((f) => f.severity === 'WARN')
      ? 'WARN'
      : 'PASS';
  return { verdict, findings };
}

/** Exit code mirroring NBB vet_skill.sh: 0 PASS, 2 WARN, 1 FAIL. */
export const vetExitCode = (v: VetVerdict): number => (v === 'FAIL' ? 1 : v === 'WARN' ? 2 : 0);
