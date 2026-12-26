# NBCLI exit-code contract

NBCLI is built to be driven by **AI agents and CI**, so exit codes are a stable contract. Add
`--json` (where supported) for a machine-readable result on **stdout**; human/error text goes to
**stderr**.

| Code | Meaning | Emitted by |
|------|---------|-----------|
| `0` | Success / allow / pass | every command on success; `check` verdict allow/warn; `eval` pass; `audit verify` intact |
| `1` | Governance failure / blocked | `check` (non-hook) verdict **block**; `eval` failed (false negative or below `--min-accuracy`); `budget` cap breach; `audit verify` broken; `validate` schema error; bad flags |
| `2` | **Agent edit blocked** (Claude Code PreToolUse contract) | `check --hook` when the verdict is block, or the payload is unparsable under a blocking profile (fail-closed) |

## `--json` support

`--json` emits a pretty-printed JSON object on stdout and suppresses the banner/tables:

- `nsb check [paths] --json` → `{ profile, verdict, totalAdjustment, enforceAdjustment, reasons, matches, policyRevision?, error? }`
- `nsb eval --json` → `{ profile, total, correct, accuracy, blockPrecision, blockRecall, falseNegatives, falsePositives, cases }`
- `nsb model-route --json` → the `RouteDecision` (or the matrix array with `--matrix`)
- `nsb stats --json` → `{ entries, byKind, totalUsd, totalTokens }`
- `nsb audit export --format json` → the (filtered) ledger entries

Exit codes are unchanged by `--json` — a blocked `check --json` still exits `1` (or `2` in `--hook`).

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

A revision pin implies the project requirement. The SHA-256 revision covers the source bytes of
the governance file and optional custom anchors, the effective anchor library and the resolved
profile. A changed comment, profile override or built-in rule can invalidate it. Standalone
checks without a complete project and MCP calls with a replacement anchor library omit the revision.
Project mode rejects replacement anchors. The stdio server uses its own workspace and ledger.

Malformed targets, unavailable or invalid policies and mismatched revisions produce
`invalid_targets`, `unavailable_policy`, `invalid_policy` or `policy_revision_mismatch`. A disabled
hook returns `hook_disabled` when a project check is required. CLI failures exit 1, hook failures
exit 2 and MCP returns a `block` verdict. Keep `--warn-only` and the `minimal` profile for advisory use.
An ordinary policy denial remains subject to the selected profile.

These checks evaluate the provided targets. A policy revision alone does not identify file
contents, establish human approval or prove that an external host enforced the decision.
`workflow validate` checks the plan specification only. Execution and receipt verification
remain the responsibility of the harness.
