# ADR-002: Skill + MCP + Hybrid ICM Convergence

- Status: ACCEPTED
- Date: 2026-12-21
- Owner: North Star Build maintainers
- Salvage provenance: `Navigata1/NorthStarBuild_2.0` branch `origin/codex/enhance-documentation-and-build-mcp,-skill,-hybrid` (`54ed38c87125b2628e8f695d081e22559bf50ff8`, 2026-02-10; specifically `docs/Hybrid_Delivery_Roadmap.md`, `docs/V1_V4_Hybrid_Synthesis.md`, `docs/V1_V3_Strategic_Combination.md`, and `docs/V1_V2_V3_V4_Comparative_Hybrid_Synthesis.md`), preserved prior to archival of `NorthStarBuild_2.0` and `NorthStarBuild_5.0`.

## Context

Prior to the `ADR-001` split (`Navigata1/NBB` as Markdown doctrine + `Navigata1/NBCLI` as executable compiler and enforcement engine), `NorthStarBuild_2.0@54ed38c` synthesized the four eras of North Star Build (V1 bootstrap philosophy, V2 BRIDGE routing, V3 application-layer contracts, V4 monorepo CLI + MCP packaging) into a single product thesis: **Skill + MCP + Hybrid delivery compiled from one `.mbf/` source of truth**.

That branch was never merged before `NBCLI` diverged ahead on `main`, and subsequent convergence work with Interpretable Context Methodology (ICM) clarified the exact architectural boundary between plain-text Markdown routing and deterministic runtime enforcement. This ADR preserves the salvaged `54ed38c` synthesis and codifies the converged Skill + MCP + Hybrid architecture for NBCLI and NBB.

## Decision

Adopt the **Skill + MCP + Hybrid** delivery model anchored on **V4 executable infrastructure compiled with V1/V2/ICM routing intelligence and V3 contract discipline**, separated by a strict typed-contract split line:

### 1. Three Delivery Modes from One `.mbf/` Source of Truth

1. **Skill / Instruction Mode (Behavioral Governance):**
   - Compiled from `.mbf/mbf-governance.yaml` + anchors + pinned NBB doctrine into portable harness files (`CLAUDE.md`, `AGENTS.md`, `.cursor/rules/mbf.mdc`, `.claude/skills/north-star-build/SKILL.md`, Windsurf, Cline, Gemini, Copilot, Aider, Junie).
   - Governs *how* the model navigates and reasons: includes the verified NBB Mini-Router, load discipline, confidence calibration, and concrete active anchor trigger summaries (never lossy category counts).
   - Generated files carry `license: MIT` (under NBB's MIT `LICENSE-CORE` resolution in `ADR-001`) so commercial and open-source repositories can adopt NBCLI cleanly.

2. **MCP & Hook Runtime Mode (Deterministic Enforcement):**
   - Enforces *what* may execute at tool-call and commit boundaries via a single unified policy loader (`loadEffectivePolicy(root)` merging built-in anchors, `.mbf/custom-anchors.yaml`, compiled `permissions.deny`/`destructive_gates`, and `.mbf/mbf-governance.yaml`).
   - Intercepts both file mutations (`Write|Edit|MultiEdit|NotebookEdit`) and shell executions (`Bash`, including `hard_stops` and shell redirections/mutations targeting protected `control_plane` paths such as `.mbf/**`, `.claude/settings*.json`, `.git/hooks/**`, `.cursor/rules/**`, and `.mbf/ledger/**`).
   - Fails closed on malformed/empty hook payloads and invalid MCP `evaluate_change` targets, auto-logs enforcement verdicts and `NSB_DISABLE_HOOKS=1` bypasses to the tamper-evident `.mbf/ledger/runs.jsonl` chain, and enforces `autonomy.default_level`, domain caps (L2-L4), `escalation_paths`, and `hooks.disabled`.

3. **Hybrid Mode (Compiled Intelligence):**
   - Combines Skill Mode (behavioral shaping + ICM progressive disclosure) with MCP/Hook Runtime Mode (mechanical verification + audit trail) so neither layer operates alone:
     - *Methodology without contracts* yields strong philosophy with weak reproducibility.
     - *Contracts without routing intelligence* yields shallow governance behavior.
     - *Hybrid* compiles routing and behavioral policy once and enforces it identically across CLI (`nsb check`), hooks (`nsb check --hook`), policy exports (`nsb policy export`), evals (`nsb eval`), and MCP (`nsb-mcp`).

### 2. The ICM / Harness Split Law

Keep work in **plain-text NBB/ICM Markdown** when failure is recoverable by inspection and the primary value is human readability, non-developer editability, and model portability (routing maps, methodology rooms, qualitative handoffs).

Move work into the **NBCLI Executable Governance Runtime** when failure causes irreversible blast radius, silent drift, control-plane self-modification, or compounding multi-step corruption (hard stops, control-plane immutability, policy precedence, schema validation, workflow handoff validation, skill supply-chain vetting, and hash-chained audit logging).

Connect the two strictly through **typed bridge contracts** (`.mbf/mbf-governance.yaml`, `.mbf/custom-anchors.yaml`, `vendor/nbb/MANIFEST.json`, and `nsb-mcp`), never by welding long-form prose into framework code.

### 3. Four-Layer Architecture (Reconciled from `V1_V4_Hybrid_Synthesis.md`)

```text
               +-----------------------------------------------+
               |              .mbf/ (single source)            |
               | governance + anchors + permissions + autonomy |
               +------------------------+----------------------+
                                        |
                      loadEffectivePolicy + nsb compiler
                                        |
          +-----------------------------+------------------------------+
          |                                                            |
+---------v----------+                                       +---------v----------+
| Layer 2: Skill /   |                                       | Layer 3: Runtime   |
| Instruction Layer  |                                       | Enforcement Layer  |
| 11 adapters +      |                                       | PreToolUse (file + |
| verified NBB       |                                       | Bash) + pre-commit |
| Mini-Router +      |                                       | + workspace-aware  |
| concrete triggers  |                                       | nsb-mcp + ledger   |
+---------+----------+                                       +---------+----------+
          |                                                            |
          +-----------------------------+------------------------------+
                                        |
                    Layer 4: Hybrid Verification & Drift Gates
              (nsb eval, nsb sync --check, nsb update --check, CI dogfood)
```

### 4. Salvaged Oversights from `54ed38c` and Their Resolution Status

The salvaged `54ed38c` documents explicitly enumerated seven production-readiness oversights. Their status in the converged NBB + NBCLI stack is:

| # | Salvaged `54ed38c` Oversight | Converged Resolution |
|---|---|---|
| 1 | Policy precedence order missing | Unified in `loadEffectivePolicy(root)`: built-in anchors -> `.mbf/custom-anchors.yaml` -> inline `mbf-governance.yaml` anchors -> compiled `permissions.deny`/`destructive_gates` -> `hooks.disabled` filter (with `control_plane` non-disableable). |
| 2 | Explicit MCP security & workspace model | `nsb-mcp` runs over stdio (and optional bearer-token loopback HTTP), auto-loads workspace `.mbf/` policy, fails closed on invalid `targets`, and auto-logs verdicts to `.mbf/ledger/runs.jsonl`. |
| 3 | Skills supply-chain integrity controls | Hardened static vetting (`nsb skill vet` aligned with NBB `vet_skill.sh`, no blanket bypass on `FAIL` rules), pinned SHA manifests (`vendor/nbb/MANIFEST.json`), and Ed25519 plugin signing (`nsb plugin sign/install`). |
| 4 | Degraded-mode / failure-mode behavior | Fail closed on missing `nsb` on `PATH`, unparsable or empty hook stdin, invalid MCP `evaluate_change` payloads, and missing required workflow stage handoff fields. |
| 5 | Regression evaluation protocol | `nsb eval` fixtures + unit/e2e parity tests + `pnpm dogfood` enforced in GitHub Actions CI on every PR. |
| 6 | Packaging & metadata consistency | `server.json` synced to package version, `.claude/skills/north-star-build/SKILL.md` aligned with frontmatter `name`, `doctor` covering all 11 adapters, and `protocols emit` aligned with `preview`/`home` MCP detection. |
| 7 | Migration & archival clarity | `NorthStarBuild_5.0` and `NorthStarBuild_2.0` archived read-only after salvaging `MBF_PART_3_CONTENT_OPS.md` (into `NBB`) and `codex@54ed38c` (into this ADR); `ADR-001` license split resolved via NBB MIT `LICENSE-CORE`. |

## Consequences

- `Navigata1/NorthStarBuild_2.0` (`codex@54ed38c`) can be archived cleanly without losing its Skill + MCP + Hybrid strategic roadmap or comparative synthesis.
- NBCLI preserves its honest capability boundary (compiler + deterministic enforcement + MCP oracle; never an unbounded model runner) while closing the policy-parity, `Bash` interception, control-plane, and routing gaps identified in both `54ed38c` and the convergence audit.
- Future hybrid orchestration work (`nsb route`, MCP room/section loading, multi-harness hook installers, Archipelago lock integration) builds directly on this typed split line without forking the architecture again.
