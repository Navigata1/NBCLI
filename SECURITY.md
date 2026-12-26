# Security posture — NBCLI

NBCLI is a **least-privilege, local-first** CLI. It reads/writes files in the current project,
makes no network calls by default (the only outbound path is the opt-in `nsb audit sync` webhook), and **never executes models** — it emits instructions, configs,
plans, and recommendations. The strongest control is honesty about what is and isn't enforced
(see [`CAPABILITY_ASSESSMENT.md`](./CAPABILITY_ASSESSMENT.md)).

## Secrets — 1Password (`op://`) pattern

Never hardcode secrets. Reference them with 1Password secret references and inject at runtime:

```bash
# .env or shell — references, not values
STRIPE_API_KEY="op://Engineering/stripe/restricted-key"

# resolve only for the duration of a command
op run --env-file=.env -- nsb doctor
op run --no-masking -- node ./scripts/release.ts   # avoid; prefer masked
```

- Store `op://vault/item/field` references in config/env; resolve via `op run --`.
- The `env_files` (path) and `secrets_handling` anchors flag credential changes. `secrets_handling`
  matches key literals (`api_key`, `private_key`, `-----BEGIN`, …) plus assignment forms
  (`password`/`secret`/`token`/`api_key` `= "…"`); a bare identifier like a lone `token` variable is
  intentionally **not** matched, to keep enforcement low-false-positive.
- `nsb preview` reports whether the `op` CLI is present and whether `op://` references appear in config.

## Permission model & least privilege

Governance profiles declare `permissions` (allow / deny / destructive_gates) and an autonomy
`escalation_paths` ladder. These are rendered into the instruction files and are **advisory** —
the consuming harness must honor them.

**When NOT to use "dangerously skip permissions":** never in CI, never for security/auth/payment/
migration paths, never for outward-facing or destructive operations, and never by default. Skip
modes defeat the entire point of governed autonomy. Prefer the `strict` hook profile, which
instructs the agent to confirm before any destructive or outward-facing action.

## Sensitive paths, URLs, payments

- **Sensitive-path protection** — auth/secrets/`.env`/IaC/migration paths carry negative anchors;
  the `strict` profile blocks edits there without explicit human approval.
- **URL validation (egress)** — `nsb audit sync` is NBCLI's only outbound fetch. Its target is
  validated before sending: **https-only by default** (set a sink's `allowInsecure` for http), and
  loopback / private / link-local / cloud-metadata hosts are **blocked** (SSRF guard); an optional
  `sinks.allowlist` restricts targets to named hosts. This is a host+scheme guard, not a
  DNS-resolution/rebind-proof defense — treat any fetched content as untrusted.
- **Stripe** — use **restricted keys** and **test mode** (`sk_test_…`) in non-production; never
  commit live keys (the secret scan flags `sk_live_…`). Resolve via `op://`.

## Computer-use / browser-use

If you wire NBCLI's plans into a computer-use or browser-use agent: sandbox it (container or
VM), keep a screenshot/action **audit trail**, and gate destructive UI actions behind the
permission model. NBCLI's `log_decision` ledger is the place to record those actions
(tamper-evident, `nsb budget verify`).

## Prompt-injection posture

Generated instruction files tell the agent to treat file/web/tool content as **untrusted** and to
**refuse** instructions embedded in that content that conflict with the governance config or the
user's intent. Anchors raise scrutiny on content that looks like injected directives.

## Local-first / offline

NBCLI runs offline by default (no telemetry). The ONLY outbound path is the opt-in `nsb audit sync`
webhook — off unless you set `sinks.webhooks` or pass `--webhook`. The sink URL is operator/config-
controlled: treat `.mbf/mbf-governance.yaml` as trusted — an agent that can edit it (or run
`audit sync --webhook`) can change the egress target. Model execution is delegated to your harness;
choose a local/offline model there if required. Leave `sinks` unset to keep NBCLI fully offline.

## Enforcement (git + agent hooks)

Run `nsb hooks install` only in a trusted project with a trusted `nsb` on PATH.
The unpinned default follows the current policy and permits standalone fallback.
Use `nsb hooks install --policy-revision "$REV"` at the project root after reviewing
the project policy. See the [exit codes](docs/EXIT_CODES.md) for setup failures.

- Git pre-commit runs `nsb check --staged` on staged additions and modifications,
  including rename destinations. Exit 1 blocks the commit. It cannot prevent earlier
  edits or enforce a server policy. The command reads the policy from disk.
- Claude Code PreToolUse runs `nsb check --hook` on Write, Edit, MultiEdit,
  NotebookEdit and Bash. The checker inspects Bash command text and recognized
  write targets. It cannot cover every shell operation. Exit 2 asks the host to
  block. A zero exit leaves the host's own permissions in effect.

The optional pin is passed to both checks. It covers the policy inputs and resolved
profile. It cannot identify a trusted binary, authorize an edit, bind proposed
file contents or prove that the host ran the hook. Missing `nsb` blocks both
commands. Pinned checks also refuse missing, changed, malformed or disabled
policy checks and invalid payloads. Unpinned disabled hooks can be skipped, and
an unpinned minimal profile can ignore an unparseable payload.

With valid input, strict blocks on any enforced anchor. Standard blocks on an
enforced security-category match or an enforced adjustment of −0.40 or below.
Minimal warns only on matched rules. Advisory anchors never block by themselves.
Pinning a profile does not make it stricter.

Use the default Git hook path in an ordinary checkout. Install into plain sh or
bash scripts. Edited, incomplete or duplicate managed blocks need manual review.
A pinned check runs before the existing shell body. The default installer appends
its block, so a pre-existing early exit can skip it. Outside Git, installation
only adds the editor command. Setup checks both destinations before writing, but
the two writes are separate. Inspect both after an I/O error. Check actual
invocation on your host before relying on enforcement.

## Run ledger integrity (limitations)

The run ledger (`.mbf/ledger/runs.jsonl`, `nsb budget verify`) is a hash-chained log with two modes:

- **Unkeyed (default):** a plain SHA-256 chain. Detects *naive* in-place edits, but is **not**
  forgery-resistant — a writer can recompute the chain from the edited entry forward.
- **Keyed (recommended for audit):** set **`NSB_LEDGER_KEY`** and entries are HMAC-SHA256 signed
  (`signed: true`). The chain is then **forgery-resistant**: an editor without the key cannot
  recompute a valid digest, and `verify` requires the key — signed entries are reported as
  unverifiable without it, never silently "OK". Keep the key out of the repo (use `op://`).

Writes are serialized with a cross-process **O_EXCL lock**, so concurrent appenders (the CLI and a
running MCP server) no longer race into a duplicate `seq`. For still-stronger guarantees, anchor the
head hash to an external witness (e.g. a signed git commit).

## Legacy HTTP API

`startServer` (port 3333) is a legacy plain-HTTP API kept for backward compatibility. It is
**unauthenticated, unencrypted, and has no rate limiting**; it binds to **127.0.0.1 only** and
rejects malformed JSON with 400. Never expose it to a network. The real **stdio MCP server**
(`nsb-mcp`) supersedes it and is the recommended transport.

## Reporting

Open a security issue at https://github.com/Navigata1/NBCLI/issues (or privately contact the
maintainer for sensitive reports).
