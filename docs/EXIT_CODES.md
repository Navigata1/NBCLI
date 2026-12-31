# NBCLI exit-code contract

NBCLI is built to be driven by **AI agents and CI**, so exit codes are a stable contract. Add
`--json` (where supported) for a machine-readable result on **stdout**; human/error text goes to
**stderr**.

| Code | Meaning | Emitted by |
|------|---------|-----------|
| `0` | Success / allow / pass | every command on success; `evidence` verdict `pass`; `check` verdict allow/warn; `eval` pass; `audit verify` intact |
| `1` | Governance failure / blocked / invalid usage | `evidence` returns a `fail` verdict, `preview` is blocked, a non-hook `check` blocks, `eval` or `policy export` cannot load policy, `eval` has a false negative or misses `--min-accuracy`, `budget` exceeds a cap, `audit verify` detects a break, `validate` finds a schema error, or flags are invalid. A refused [hook setup](#hook-setup) also exits 1. |
| `2` | **Agent edit blocked** or **evidence unverified** | `evidence` returns an `unverified` verdict. Under the Claude Code PreToolUse contract, `check --hook` blocks on a policy denial, an invalid target, a policy load or revision failure, or `hook_disabled` when a project check is required. See advisory exceptions below. |

## `--json` support

`--json` emits a pretty-printed JSON object on stdout and suppresses the banner/tables:

- `nsb check [paths] --json` → `{ profile, verdict, totalAdjustment, enforceAdjustment, reasons, matches, policyRevision?, error? }`
- `nsb preview --json` → `{ schemaVersion: 1, verdict, policyRevision }`
- `nsb eval --json` → `{ profile, total, correct, accuracy, blockPrecision, blockRecall, falseNegatives, falsePositives, cases }` or `{ error }` on a policy load failure.
- `nsb model-route --json` → the `RouteDecision` (or the matrix array with `--matrix`)
- `nsb stats --json` → `{ entries, byKind, totalUsd, totalTokens }`
- `nsb audit export --format json` → the (filtered) ledger entries
- `nsb evidence --expect rule.json --result result.json` → `{ verdict, reason }` on stdout by default. Omit `--json`.

For [evidence checks](evidence.md), require the matching verdict and exit code together.
Invalid flags also exit 1, with a diagnostic on stderr and no verdict on stdout.
Treat missing, malformed or inconsistent output as unverified. Only a valid `fail`
verdict with exit 1 establishes a reported check failure.

Exit codes are unchanged by `--json`. A failed policy or target check emits an error code,
empty matches and no revision. The PreToolUse hook uses stderr and its exit code even with
`--json`. Failed policy exports leave stdout and any existing output file untouched.

## Previewing a project policy

Run `nsb preview --json` at the project root. It loads the project policy and dry-runs
the selected instruction generators. A verdict of `ready` or `warning` exits 0 with a
64-character lowercase SHA-256 revision. An unavailable or invalid policy, no selected
tools or an incomplete render returns `blocked`, exits 1 and sets the revision to
`null`. JSON omits paths, config values and diagnostics. Use `nsb preview` locally
to inspect warnings. Preview assumes regeneration with overwrites enabled. It never
writes instructions or grants permission to change files.

## Checking instruction files

Omitting `tools.enabled` keeps the defaults. An empty selection or unknown tool
blocks instruction generation, even without TruthStar. `nsb doctor` and
`nsb validate` report selection errors separately from handoff errors.

With `tools.truthstar: true`, a missing, zero-byte, unreadable or linked
project page blocks generation. So do links at checked destinations or
edited or unstamped selected instruction files. These checks apply to
`init --truthstar`, `update`, dry runs, `update --check`, `doctor`, `validate`
and `preview`. A guard refusal exits 1. In particular, `preview --json`
returns `{"schemaVersion":1,"verdict":"blocked","policyRevision":null}`
on refusal. The revision does not cover the page contents.

`skill add` checks its own destination even if the skill is outside the
configured set. With opt-in disabled, a legacy skill with NBCLI’s header
can be regenerated after a private recovery copy is saved. A damaged stamp,
unrecognized header, linked destination or failed backup blocks replacement
and exits 1. See [skill migration](../README.md#optional-project-handoff).

## Checking a project policy

Use the project root as the working directory. The default standalone check can use built-ins
without a project file. A malformed policy is an error. For a project-bound decision, require a
complete `.mbf/mbf-governance.yaml` and valid custom rules, then compare the revision with a
previously reviewed value.

| Surface | Require project | Require a specific revision |
| --- | --- | --- |
| File check | `nsb check notes.txt --require-project-policy --json` | `nsb check notes.txt --policy-revision "$REV" --json` |
| PreToolUse stdin | `nsb check --hook --require-project-policy` | `nsb check --hook --policy-revision "$REV"` |
| MCP stdio `evaluate_change` | `requireProjectPolicy: true` | `expectedPolicyRevision: "<64 lowercase hex characters>"` |
| Install local commands | Unpinned installation permits standalone fallback | `nsb hooks install --policy-revision "$REV"` |

A revision pin implies the project requirement. The SHA-256 revision covers the source bytes of
the governance file and optional custom anchors, the effective anchor library and the resolved
profile. A changed comment, profile override or built-in rule can invalidate it. Standalone
checks without a complete project and MCP calls with a replacement anchor library omit the revision.
Project mode rejects replacement anchors. A standalone replacement must be a valid anchor
collection with valid patterns. The stdio server uses its own workspace and ledger for all tools.

A malformed revision or unknown profile is `invalid_policy`. A well-formed revision
that differs from the project is `policy_revision_mismatch`. This also applies to MCP
requests. The default `eval` profile is strict. An invalid override stops evaluation.

Malformed targets, unavailable or invalid policies and mismatched revisions produce
`invalid_targets`, `unavailable_policy`, `invalid_policy` or `policy_revision_mismatch`. A disabled
hook returns `hook_disabled` when a project check is required. CLI failures exit 1, hook failures
exit 2 and MCP `evaluate_change` returns a `block` verdict. The explicit `--warn-only` flag keeps
the exit code at 0. Ordinary policy decisions follow the selected profile. Outside project
mode, a disabled hook can be skipped and the `minimal` profile can skip an unparseable payload.

Policy load failures in stdio `verify_autonomy` and `list_anchors` return a tool error with
`{ error }` in the text content. The legacy loopback `/verify-autonomy` endpoint returns HTTP
503 with `{ error }`. Neither response authorizes the action.

These checks evaluate the provided targets. A policy revision alone does not identify file
contents, establish human approval or prove that an external host enforced the decision.

## Hook setup

`nsb hooks` defaults to `status`. These commands have no JSON mode.

| Action | Exit 0 | Exit 1 |
| --- | --- | --- |
| `install` | Installed the local commands. Outside Git only the editor command is installed. | Invalid or stale pin, missing, unreadable or invalid project policy, pinned install below the Git root, attempted downgrade or setup failure. |
| `status` | Inspected configuration, even if hooks are absent or the CLI is missing on PATH. | Cannot inspect configuration safely, or a pin was supplied. |
| `uninstall` | Removed managed commands or found none. | Cannot safely inspect or remove commands, or a pin was supplied. |

An unknown action exits 1. Malformed settings, an edited managed Git block, a linked
target or a redirected hooks directory can make any action fail. Check both destinations
after a write error. Git and editor settings are updated separately.

Only `install` accepts `--policy-revision`. It checks the project before writing.

- `invalid_policy` means the pin is malformed or the policy contains invalid data, such as malformed YAML.
- `unavailable_policy` means the required governance file is missing or a policy file cannot be read as a regular file.
- `policy_revision_mismatch` means the project loaded successfully but its revision differs from the supplied pin.

Reinstall with a reviewed pin or deliberately uninstall the managed commands first.

Successful setup or inspection cannot establish host execution. During execution a Git
pre-commit refusal exits 1. A pinned PreToolUse command exits 2 on refusal.
