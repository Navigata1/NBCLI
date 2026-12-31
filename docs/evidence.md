# Check one project result

Use `nsb evidence --expect rule.json --result result.json` after a check produces a receipt.
The command reads only the supplied local files. No setup, network, model or TruthStar page
is required. `nsb workflow validate` still checks a plan's structure.

## Inputs and trust

Before running the check, agree on the target, precise revision, check ID, artifact ID and
required outcome. Get the receipt's SHA-256 from a trusted independent record, such as
the original CI job manifest. Freeze those values in the expectation before reviewing the
candidate receipt. **Never create the expectation by hashing the file being judged.**
If a party controls both files it can manufacture a match. Keep both stable during the check.

Each input must be a regular file under the current project directory. Use relative paths
without parent traversal or links. Use a single UTF-8 JSON object up to 16 KiB with the
exact fields below, each a nonempty string without surrounding whitespace. Names and
values are case-sensitive. Version 1 accepts only `"expected": "pass"`. Any other
expectation, including `"fail"`, leaves the claim unverified even if the receipt
reports the same value. A receipt can report either `"result": "pass"` or
`"result": "fail"`.

The artifact here is the result receipt itself. If a claim concerns
a separate build, the trusted check must have verified that build and included its identity
in the receipt. The CLI cannot prove that the producer ran the check or that the inputs
remain current. Recheck the expected revision and provenance before acting.

Example `result.json` for an illustrative revision. These exact bytes have no trailing newline.

```json
{
  "schema": "truthstar-result-v1",
  "target": "export",
  "revision": "rev-1",
  "check": "rows",
  "artifact": "report",
  "result": "pass"
}
```

Example `rule.json`. The lowercase hex digest covers all receipt bytes, including whitespace.

```json
{
  "schema": "truthstar-expect-v1",
  "target": "export",
  "revision": "rev-1",
  "check": "rows",
  "artifact": "report",
  "expected": "pass",
  "sha256": "57fb43ee94f1ee05d562d7f0554d342feb6513dfea21eb3c78f4f2b5eab79929"
}
```

## Decision and phase gate

A correctly invoked check prints one JSON object with `verdict` and `reason` on stdout.
Omit `--json`. Invalid flags also exit 1 but print a diagnostic to stderr without
a verdict. Treat that as an unverified invocation. See the [exit-code contract](EXIT_CODES.md).

| Exit | Verdict      | Meaning                                                                                  |
| ---- | ------------ | ---------------------------------------------------------------------------------------- |
| 0    | `pass`       | The receipt matches the pinned claim and records `pass`.                                 |
| 1    | `fail`       | The receipt matches the pinned claim and records `fail`.                                 |
| 2    | `unverified` | Missing, unreadable, malformed, changed or unrelated proof, including an unknown result. |

For an Archipelago project, use this gate in the relevant phase after the producer runs.
Keep kickoff and its policy preview unchanged.

```json
{
  "id": "P2-rows",
  "title": "Confirm export rows",
  "command": "nsb evidence --expect rule.json --result result.json"
}
```

Use a trusted CLI installation. Archipelago's loop records the exit code and skips gates
that already passed. Use a new gate ID for a changed revision or receipt and inspect the
captured JSON before acting. Require both exit zero and a valid pass verdict. A command
error or missing verdict leaves the claim unverified. Hold dependent actions on either
non-pass outcome. Preserve unrelated findings. No check authorizes a write or release.
