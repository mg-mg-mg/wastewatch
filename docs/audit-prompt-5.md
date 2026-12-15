# Independent audit round 5 — closing check

You are an independent auditor. **Modify nothing.** Your only new file is `AUDIT5.md` at the repository root. Read-only commands and the four gates (`bun test`, `bun run typecheck`, `bun run lint`, `bun run fmt:check`) with `PATH=/workspace/.tools/bin:$PATH GOMAXPROCS=1 GOGC=30`. No network, no browser.

Repository `/workspace/projects/wastewatch`, commit `4ebf4cd`.

## What changed since your round 4 (`AUDIT4.md`)

- **Demo direction**: the paired percentage is computed from the unrounded medians; an increase never prints "less", an equal pair prints `unchanged`, a sub-percent change is labelled as such, with tests for each.
- **Price provenance**: `bench/results.json` records `assumedPriceUsdPerMillion`; `appendRun` refuses a merge when the assumption differs; the paired cost block is null whenever an assumption was used, so an assumed price cannot be shown as a saving. Tests cover the refused merge and the null paired cost.
- **Egress**: `src/telemetry/egress.test.ts` loads the SDK after stubbing `fetch`, runs one turn through the real `chatComplete`, and asserts neither `sentry-trace` nor `baggage` is present.
- **Documents**: the README audit block is now a field template (`<n>` placeholders, no invented numbers); the v0/v1 table says caching applies to reads and that v0 emits five identical rejection spans; the loop findings are described as counts, not time; the ledger's "not a receipt" limit and the keyless-endpoint limit are both in the honest notes; the spike capture is marked as external; `DEMO.md` starts with endpoint setup, treats every cue as conditional, uses `n/a` instead of an em dash and no longer claims the ledger proves receipt; `SUBMISSION.md` describes the malformed-argument case as five rejection spans plus a correction instruction, and scopes the comparison to fixtures, requested model and starting prompt.

## Required checks

1. Verify each bullet above against the code and the test that proves it; PASS/FAIL with `file:line` and what the test asserts.
2. Re-read `README.md`, `SUBMISSION.md` and `DEMO.md` once more for any sentence the code contradicts and any number that is neither reproducible by a fixture/test nor a `⟦...⟧`/`<n>` placeholder. List each one you still find, with the smallest correction.
3. Confirm `git status` is clean and `git ls-files -- bench/results.json runs/ demo/index.html` is empty.
4. State whether the six original defects are now closed in the code.

## Verdict

`PASS` or `FAIL` for this scope: the six original defects, A–F, the round 3 and round 4 items, and document/code agreement. `PASS` requires that no document states something the code does not do, and that every remaining gap (hosted benchmark, Sentry screenshots for a full agent run, demo URL, video) is written down as external evidence. The missing external evidence itself is not a FAIL reason. If you return `FAIL`, every remaining item must be a concrete correction, not a general worry, and you must say how much of the substance score it costs.

Write `AUDIT5.md` with the per-item table, the remaining corrections (if any), the external evidence list and a substance score /100 on the same three criteria as `AUDIT1.md`.
