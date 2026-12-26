# NBCLI exit-code contract

NBCLI is built to be driven by **AI agents and CI**, so exit codes are a stable contract. Add
`--json` (where supported) for a machine-readable result on **stdout**; human/error text goes to
**stderr**.

| Code | Meaning | Emitted by |
|------|---------|-----------|
| `0` | Success / allow / pass | every command on success; `check` verdict allow/warn; `eval` pass; `audit verify` intact |
| `1` | Governance failure / blocked | A non-hook `check` blocks, `eval` or `policy export` cannot load policy, `eval` has a false negative or misses `--min-accuracy`, `budget` exceeds a cap, `audit verify` detects a break, `validate` finds a schema error, or flags are invalid. |
| `2` | **Agent edit blocked** (Claude Code PreToolUse contract) | `check --hook` blocks on a policy denial, an invalid target, a policy load or revision failure, or `hook_disabled` when a project check is required. See advisory exceptions below. |
| `1` | Hook management refused | `hooks install`, `hooks status` or `hooks uninstall` cannot validate the request or safely access the configuration. See [hook setup](#hook-setup). |

## `--json` support

`--json` emits a pretty-printed JSON object on stdout and suppresses the banner/tables:

- `nsb check [paths] --json` → `{ profile, verdict, totalAdjustment, enforceAdjustment, reasons, matches, policyRevision?, error? }`
- `nsb eval --json` → `{ profile, total, correct, accuracy, blockPrecision, blockRecall, falseNegatives, falsePositives, cases }` or `{ error }` on a policy load failure.
- `nsb model-route --json` → the `RouteDecision` (or the matrix array with `--matrix`)
- `nsb stats --json` → `{ entries, byKind, totalUsd, totalTokens }`
- `nsb audit export --format json` → the (filtered) ledger entries

Exit codes are unchanged by `--json`. A failed policy or target check emits an error code,
empty matches and no revision. The PreToolUse hook uses stderr and its exit code even with
`--json`. Failed policy exports leave stdout and any existing output file untouched.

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
| `install` | Installed the local commands. Outside Git only the editor command is installed. | Invalid or stale pin, missing required policy, pinned install below the Git root, attempted downgrade or setup failure. |
| `status` | Inspected configuration, even if hooks are absent or the CLI is missing on PATH. | Cannot inspect configuration safely, or a pin was supplied. |
| `uninstall` | Removed managed commands or found none. | Cannot safely inspect or remove commands, or a pin was supplied. |

An unknown action exits 1. Malformed settings, an edited managed Git block, a linked
target or a redirected hooks directory can make any action fail. Check both destinations
after a write error. Git and editor settings are updated separately.

Only `install` accepts `--policy-revision`. It checks the project before writing.
A malformed pin produces `invalid_policy`, a valid but stale pin produces
`policy_revision_mismatch` and an absent required policy produces `unavailable_policy`.
Reinstall with a reviewed pin or deliberately uninstall the managed commands first.

Successful setup or inspection cannot establish host execution. During execution a Git
pre-commit refusal exits 1. A pinned PreToolUse command exits 2 on refusal.
