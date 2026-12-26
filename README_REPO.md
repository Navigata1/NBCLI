# NBCLI — repository guide

This repository contains **NBCLI** (the NorthStar Bootstrap CLI edition of North Star Build),
its packages, the real MCP server, and the supporting methodology documents.

## Repo layout

```
NBCLI/
├── packages/
│   ├── core/        # SSAP confidence engine, anchors, run ledger, budgets
│   ├── schema/      # Ajv JSON-Schema validators
│   ├── anchors/     # built-in anchor libraries (embedded)
│   ├── cli/         # the CLI (bins: northstarbuild, nsb)
│   └── mcp-server/  # real MCP (stdio) server + legacy HTTP API (bin: nsb-mcp)
├── apps/            # docs (Astro) + marketing (Next.js)
├── examples/        # sample governed projects
├── docs/            # strategy, blueprint, and research docs
├── scripts/         # release + scan (encoding/secrets) tooling
├── BRIDGE.md · NORTH_STAR_BOOTSTRAP.md · vendor/nbb/ (NBB v6.5 doctrine) · superseded/ (legacy v6.0)
└── BASELINE.md · CAPABILITY_ASSESSMENT.md · MIGRATION.md · SECURITY.md
```

## Develop

```bash
pnpm install
pnpm build          # turbo build all packages
pnpm typecheck
pnpm test           # vitest across packages
pnpm lint
pnpm scan           # encoding (mojibake/U+FFFD) + secret scan
```

## Documentation

Run `pnpm --filter @nsb/docs build` from the repository root to render and
verify the five Starlight routes. The build
[refreshes the Astro content cache](https://docs.astro.build/en/reference/cli-reference/#--force)
so existing checkouts include previously unchanged pages. The
[Starlight collection](https://starlight.astro.build/manual-setup/)
lives in `apps/docs/src/content.config.ts`. A missing route, a wrong heading or
a page without a searchable body fails the build. The route check also verifies the English search index. Run `pnpm --filter @nsb/docs preview` to inspect the result.
To add a page, update the sidebar, [route check](apps/docs/scripts/verify-routes.mjs)
and [navigation test](tests/documentation.spec.ts). The browser workflow
runs on pull requests targeting main or master and on pushes to those branches.

With the Playwright browsers installed, `pnpm exec playwright test` builds and serves
the guides on `127.0.0.1:4391` and the landing page on `127.0.0.1:4392`.
Keep both ports free. The tests follow all four guide links, open the CLI through the narrow menu and find
the handoff topic through the local search index. On the landing page they
exercise the dry-run link and the payment example at phone and desktop
widths, then check the three repository links without loading GitHub.

## Landing page

The example uses the [v2.5 index at the pinned NBB revision](https://github.com/Navigata1/NBB/blob/f92d61607be030a2084c8d48b1ad0ad073bd9921/master-build-framework/MASTER_BUILD_FRAMEWORK_v2.5.md?plain=1#L177-L181).
The [vendor manifest](vendor/nbb/MANIFEST.json) supplies the revision checked by Playwright.
Before updating the pin, confirm MBF Category 49 (Dashboards & Internal Tools)
and MBF Category 51 (Payments & Billing) in that revision. Update the example,
source link and expected headings together if the catalog changes.

Use `pnpm --filter @nsb/web start` after the workspace build to serve the page.
The web [package configuration](https://turborepo.dev/docs/reference/package-configurations)
keeps Next.js outputs for a cache hit. The site uses fonts available on the reader’s device.

The web build runs `pnpm run lint` first and stops on errors. This uses the
workspace ESLint 9 configuration. `next build --no-lint` avoids a second pass
through the Next.js 14 lint adapter, which sends obsolete options to ESLint.
Run `pnpm --filter @nsb/web typecheck` for a separate TypeScript check.

## Quick start

```bash
# Inspect the built CLI from the repository root.
node packages/cli/dist/cli.js --help
```

See the [quick start](QUICK_START.md) to preview a project without a global installation.

## License

**MIT** — see [`LICENSE`](./LICENSE).
