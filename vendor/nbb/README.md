# vendor/nbb — pinned NBB doctrine (DO NOT EDIT BY HAND)

This directory is a **vendored, pinned subset** of NBB (`Navigata1/NBB`) doctrine that NBCLI
enforces and emits. **NBB is the single source of truth** — see `../../docs/ADR-001-nbb-realignment.md`.

- Source: https://github.com/Navigata1/NBB
- Pinned commit: `f92d61607be030a2084c8d48b1ad0ad073bd9921` (Blueprint v6.5 / MBF v2.5)
- Refresh (maintainer, needs git+network): `nsb sync`
- Verify (offline, runs in `pnpm dogfood`): `nsb sync --check` — fails on any drift vs `MANIFEST.json`.

This is the **doctrine subset** NBCLI needs to enforce/emit (HARD_STOPS, governance, tokenomics,
protocols, skills supply-chain, the NBB_CORE bootstrap). It is intentionally NOT the full methodology:
the ~4 MB Blueprint v6.5 / MBF v2.5 are **referenced on demand** (tokenomics doctrine — never
front-load), not vendored.

## License (resolved seam — Decision #3)

The vendored compiled core subset in `vendor/nbb/` (`bootstrap/NBB_CORE.md`, `HARD_STOPS.md`,
`docs/governance/**`, `docs/protocols/**`, `scripts/vet_skill.sh`, `bootstrap/context-budget.json`)
is dual-licensed **MIT** under `./LICENSE-CORE`, matching the **MIT** NBCLI engine (`packages/**`)
and all NBCLI-generated project files (`license: MIT`). Long-form NBB Blueprint and MBF books remain
**CC BY-NC-SA 4.0** under `./LICENSE` (c) North Star Build / @NavigatingTruth. See `../../NOTICE`
and `../../docs/ADR-001-nbb-realignment.md`.
