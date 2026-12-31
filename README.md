# NBCLI — NorthStar Bootstrap CLI

**Governed autonomy for AI-native development.** NBCLI is the CLI edition of the North Star Build
(NSB) methodology, modernized for the mid-2026 agentic landscape.

NBCLI compiles one canonical governance config (`.mbf/mbf-governance.yaml`) into **tool-native
instruction files** (`CLAUDE.md`, `AGENTS.md`, Cursor rules, and a Claude `SKILL.md`) from a single
source of truth, and ships a **real MCP server** so the same governance is callable at runtime.

> **Honesty first.** "Governance" here means guardrails *written into instruction files an agent
> reads* plus an *advisory* confidence/budget/permission model — not OS-level enforcement. What is
> genuinely enforced vs. advisory vs. deferred is spelled out in
> [`CAPABILITY_ASSESSMENT.md`](./CAPABILITY_ASSESSMENT.md). Don't take a claim here on faith; that
> file tells you exactly what's real.

---

## Install

For a source build, follow the [local quick start](QUICK_START.md). Use
the following global install only if you have verified a published release.

```bash
npm i -g @nsb/cli      # bins: northstarbuild, nsb
```

Or use the **standalone monolith** — a single file that runs on Node ≥ 22 with no `node_modules`:

```bash
pnpm --filter @nsb/cli build:standalone
node packages/cli/dist/nsb-standalone.js --help
```

**Docker:**

```bash
docker build -t nbcli . && docker run --rm -v "$PWD:/work" nbcli init --dry-run --yes
```

**GitHub Action (CI):**

```yaml
- uses: Navigata1/NBCLI@v2.28.0   # pin a released tag (not yet published — see note below)
  with: { mode: check, profile: strict }   # or mode: eval
```

(npm/Action install depends on `@nsb/cli` being published — see `CAPABILITY_ASSESSMENT.md` for release status.)

---

## Commands

| Command | What it does |
|---|---|
| `nsb` / `nsb home` | Dynamic home screen + project status |
| `nsb init` | Scaffold `.mbf/` governance + generate instruction files. `--dry-run` previews with a ready/warning/blocked verdict. |
| `nsb preview` | Inspect the project and planned writes. Use `--json` for the verdict and policy revision. No model call. |
| `nsb validate` | Validate `.mbf` config + anchors against the JSON Schema |
| `nsb update` | Regenerate instruction files; merge custom anchors. `--dry-run` diff; `--check` drift guard. |
| `nsb doctor` | Environment + config + hook-profile + run-ledger diagnostics |
| `nsb model-route` | Recommend a model tier + effort/fast flags for a task (recommends, never executes) |
| `nsb budget` | Spend vs caps; `record` / `verify` the tamper-evident run ledger |
| `nsb skill` | `list` / `add` / `eval` / `stocktake` / `vet` (default-deny supply-chain gate) |
| `nsb evidence` | [Check a local result receipt](docs/evidence.md) against an independently pinned expectation |
| `nsb workflow` | Emit / validate a bounded parallel sub-agent plan (typed IO, caps, adversarial verify) |
| `nsb worktree` | Isolated parallel runs via real `git worktree` (create / list / remove) |
| `nsb sandbox` | Run a command in an isolated Docker container (network off by default) |
| `nsb check` | Enforce risk anchors over files / staged changes — exit nonzero to **block** |
| `nsb hooks` | Install/remove enforcement hooks (git pre-commit + Claude Code PreToolUse) |
| `nsb adapters` | List/detect adapters — 11 adapters (10 files; codex+grok share AGENTS.md) incl. Grok/Aider/Junie (`--detect` scans the repo) |
| `nsb eval` | Score the governance engine against labeled fixtures (accuracy / precision / recall) |
| `nsb audit` | Report / verify / export / **sync** the run ledger (JSON/CSV; opt-in webhook) |
| `nsb protocols` | Emit MCP host config + memory-backend + protocol guidance (.mbf/integrations) |
| `nsb stats` | Local-only ledger metrics — no network (`--json` for agents) |
| `nsb policy` | Export anchors as policy-as-code (OPA/Rego, Cedar) |
| `nsb sign` | Ed25519 detached signing of artifacts (keygen | file) |
| `nsb verify` | Verify an Ed25519 detached signature |
| `nsb plugin` | Manage local signature-verified plugins (list | install | remove) |
| `nsb-mcp` | Start the real MCP (stdio) server exposing the governance tools |

```bash
nsb init --profile professional --tools claude,cursor,codex,skill
nsb init --dry-run --yes        # preview only — writes nothing
nsb model-route --kind plan --risk high --confidence uncertain
nsb budget record --usd 0.50 --tokens 1500 && nsb budget verify
```

---

## What `nsb init` generates

```
.mbf/
  mbf-governance.yaml          # canonical governance config (profile, confidence, hooks, budgets, permissions, routing)
  anchors.yaml                 # combined risk anchors (generated)
  custom-anchors.yaml          # your overrides
CLAUDE.md                      # Claude Code instructions
AGENTS.md                      # Codex instructions
.cursor/rules/mbf.mdc          # Cursor rules
.claude/skills/north-star-build/SKILL.md   # Claude skill (same source of truth)
```

All instruction files are rendered from one `buildInstructionBody()` — change governance once,
regenerate everywhere with `nsb update`.

### Optional project handoff

If you use TruthStar, review your own `TRUTHSTAR.md` at the project root first.
For a new project, run `nsb init --yes --truthstar`. For an existing NBCLI
project, set `truthstar: true` inside the existing `tools` mapping in
`.mbf/mbf-governance.yaml`. Keep your enabled tools or omit `tools.enabled` to use
the defaults. Preview with `nsb update --dry-run`, then run `nsb update` and
`nsb update --check` for NBCLI-managed files.
If you maintain an entry file yourself, link to the page there and keep that tool
out of the generated set. Regeneration overwrites selected instruction files.

The shared generator adds one advisory reference per output. It never copies,
creates or edits `TRUTHSTAR.md`. The presence check rejects a missing,
zero-byte, unreadable, hard-linked or symlinked page. In opted-in projects,
`nsb doctor`, `nsb validate`, `nsb preview` and generation also flag edited or
linked outputs. `nsb skill add` checks the skill destination even when it is
outside the enabled set and writes the same stamped skill as `nsb update`.
Review page content separately. Its contents are outside the generated-file
stamp and cannot grant tool access.

**Starting a new conversation.** Hosts vary in how they load project files.
Ask the reader to open its entry file first and follow its project handoff
reference. For example, “Read AGENTS.md first and follow its project handoff
reference within the existing permissions.” If the host lacks file access,
provide the reviewed page directly with the current brief.

To remove the reference, set `truthstar: false` and regenerate.

**Migrating an existing skill.** Outside TruthStar, `nsb skill add` keeps its
legacy unstamped format. Regenerating after config or anchor changes still
works. If an unstamped file with NBCLI’s original header differs from the new
render, NBCLI saves a private sibling copy named `.SKILL.md.<uuid>.bak` before
replacing it. Review this copy for edits and private content before sharing
the directory. A different header, a damaged stamp or a linked file blocks
replacement. Before opting in, review and move the old
`.claude/skills/north-star-build/SKILL.md` to a safe backup outside the
generated paths. Enable TruthStar, run `nsb skill add`, and compare the new
stamped skill with your backup. To keep a handwritten skill, leave it in place,
exclude `skill` from `tools.enabled`, and skip `nsb skill add`.

---

## Governance model

- **Instruction-Based Enforcement (IBE)** — governance is compiled into tool-native instructions.
- **SSAP confidence** — weighted 1–5 factor scores + signed anchor adjustments → a confidence
  level and recommendation. Deterministic and unit-tested.
- **Risk anchors** — substring/regex/glob rules over paths/content that lower confidence on
  sensitive changes (auth, secrets, migrations, …).
- **Hook profiles** `minimal | standard | strict` — rendered into instructions; map to gate strictness.
- **Budgets & permissions** — per-run/per-project cost caps and an allow/deny + destructive-gate
  model (advisory; rendered into instructions and checked by `nsb budget`).
- **Run ledger** — a hash-chained JSONL log (`nsb budget verify`), lock-protected against concurrent
  writers. Set **`NSB_LEDGER_KEY`** to HMAC-sign entries (**forgery-resistant**); unkeyed, it detects
  naive edits only. Supports per-run budgets via `runId`. See [`SECURITY.md`](./SECURITY.md).

See [`SECURITY.md`](./SECURITY.md) for the security posture (1Password `op://`, sandboxing,
prompt-injection stance, least privilege).

---

## Local enforcement

Run `nsb hooks install` from the project root to add Git pre-commit and Claude Code
PreToolUse commands. The default follows the current policy and permits standalone
fallback. To keep a **reviewed project revision**, obtain the `policyRevision` from
a successful `nsb check <existing-file> --require-project-policy --json`, review the
policy, and pass the accepted value explicitly.

```bash
nsb hooks install --policy-revision "$REV"
nsb hooks status
```

The installer checks the revision before writing. A pinned command blocks missing,
invalid, disabled or changed policy checks. Reinstall with a newly reviewed revision
to rotate it. An unpinned install refuses to drop an existing pin. To remove managed
commands, run `nsb hooks uninstall`. Other entries remain in place. Inspect both files
after an installation error. The two filesystem writes are separate.

- Git checks staged additions and modifications, including rename destinations, using
  the project policy on disk. A refusal blocks the commit. Git does not prevent edits.
- The PreToolUse command handles Write, Edit, MultiEdit, NotebookEdit and selected
  Bash checks including file redirections and recognized destinations of `tee`, `cp`
  and `mv`. It exits 2 to block. A zero exit leaves host permissions in effect.
  For a warning, the hook emits a JSON `systemMessage` naming up to three matched
  rules. Check the host's warning output separately from the exit code. A warning
  does not approve the action or change the host's permission decision.
  It cannot detect every shell write. Check the [host contract](https://code.claude.com/docs/en/hooks)
  and verify the command runs in your host before relying on it.

Use a normal Git checkout with the default hooks directory and a trusted `nsb` on
PATH. Outside Git only the editor command is installed. Use manual configuration
for linked targets, shared worktrees or custom hook directories. Status labels
managed commands as pinned or standalone. It does not validate the current policy.
See the [hook setup exit codes](docs/EXIT_CODES.md#hook-setup).
A pin binds policy inputs and profile, leaving the installed binary, proposed
file bytes, host execution and human approval to be checked separately.

---

## MCP

`nsb-mcp` is a genuine [Model Context Protocol](https://modelcontextprotocol.io) server over stdio
(built on `@modelcontextprotocol/sdk`) exposing `check_confidence`, `verify_autonomy`, `log_decision`, `evaluate_change`, `list_anchors`, and `audit_query`. A legacy plain-HTTP API (`startServer`) remains for backward compatibility — it is
**unauthenticated and unencrypted, binds to loopback (127.0.0.1) only (set `NSB_HTTP_TOKEN` to require a bearer token), and must never be exposed to
a network**. Prefer the stdio MCP server.

Example MCP client config:

```json
{ "mcpServers": { "north-star": { "command": "nsb-mcp" } } }
```

---

## Methodology documents

For the current Blueprint v6.5 and MBF v2.5, start with the
[NBB routing table](https://github.com/Navigata1/NBB/blob/main/BRIDGE.md).
This checkout carries a pinned subset in [vendor/nbb](vendor/nbb/README.md).
Its root [BRIDGE.md](BRIDGE.md) describes the older v6.0 and v2.0 books.
`NORTH_STAR_BOOTSTRAP.md` is retained for historical reference.

---

## Project docs

- [`BASELINE.md`](./BASELINE.md) — pre-modernization architecture snapshot
- [`CAPABILITY_ASSESSMENT.md`](./CAPABILITY_ASSESSMENT.md) — real vs advisory vs deferred
- [`MIGRATION.md`](./MIGRATION.md) — upgrading from 0.1.0
- [`CHANGELOG.md`](./CHANGELOG.md) — release ledger
- [`SECURITY.md`](./SECURITY.md) — security posture

---

## License

**MIT** — see [`LICENSE`](./LICENSE). (Earlier methodology essays referenced CC BY-NC-SA; the
`LICENSE` file is authoritative and the project is MIT.)
