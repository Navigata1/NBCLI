# Quick Start — NBCLI (NorthStar Bootstrap CLI)

## 1) Choose the CLI

For a source checkout, use Node 22 or newer and the pnpm version pinned in
`package.json`. Start at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@nsb/cli...
NSB_CLI="$PWD/packages/cli/dist/cli.js"
node "$NSB_CLI" --help
```

In the same shell, change to your target project. In the examples below,
replace `nsb` with `node "$NSB_CLI"` for a local build. If you already have a
reviewed CLI installed, use `nsb` directly. Check [release status](CAPABILITY_ASSESSMENT.md)
before relying on an npm package. The MCP server is a separate executable.

## 2) Preview, then initialize

```bash
nsb init --dry-run --yes --profile professional --tools claude,cursor,codex,skill
# Review the proposed files first. On a new project, initialize with the same selection.
nsb init --yes --profile professional --tools claude,cursor,codex,skill
```

Creates `.mbf/{mbf-governance,anchors,custom-anchors}.yaml`, plus `CLAUDE.md`, `AGENTS.md`,
`.cursor/rules/mbf.mdc`, and `.claude/skills/north-star-build/SKILL.md`.

For a project handoff, keep a reviewed `TRUTHSTAR.md` at the root. Check
`nsb init --help` for optional link support before initializing. See the
[CLI guide](apps/docs/src/content/docs/cli.mdx) for the manual path and
the difference between routing a request and enforcing an action.

## 3) Validate & diagnose

```bash
nsb validate
nsb doctor                 # env + hook profile + run-ledger integrity
```

## 4) Use the governed-autonomy surface

```bash
nsb model-route --kind plan --risk high      # which model + effort for a task
nsb budget                                   # spend vs caps
nsb skill eval                               # score the generated skill
nsb workflow show                            # bounded parallel sub-agent plan
nsb-mcp                                       # start the MCP (stdio) server
```

## 5) Regenerate after edits

```bash
nsb update                 # --dry-run to preview the diff
```

---

## Optional: the methodology documents

For the current Blueprint v6.5 and MBF v2.5, start with the
[NBB routing table](https://github.com/Navigata1/NBB/blob/main/BRIDGE.md).
This checkout carries a pinned subset in [vendor/nbb](vendor/nbb/README.md).
Its root [BRIDGE.md](BRIDGE.md) describes the older v6.0 and v2.0 books.
`NORTH_STAR_BOOTSTRAP.md` is retained for historical reference.

Build with intention. Ship with confidence.
