# Independent audit round 6 — closing check

You are an independent auditor. **Modify nothing.** Your only new file is `AUDIT6.md` at the repository root. Read-only commands and the four gates (`bun test`, `bun run typecheck`, `bun run lint`, `bun run fmt:check`) with `PATH=/workspace/.tools/bin:$PATH GOMAXPROCS=1 GOGC=30`. No network, no browser.

Repository `/workspace/projects/wastewatch`, commit `719bc48`.

## What changed since your round 5 (`AUDIT5.md`, written against `4ebf4cd`)

Commit `068a548` (round 5 partial):
- **C1**: `src/demo/build.ts` compares the unrounded percentage with 1 before rounding; tests cover ±0.1%, ±0.5% and ±0.9% with equality and direction preserved.
- **T1 partial**: `assumedPriceUsdPerMillion` is optional in the parsed schema; a file missing it keeps its usage and suppresses cost. (Superseded by `719bc48` below.)
- **Documents**: README table row for rejected arguments, README loop wording, SUBMISSION comparison scope sentence, DEMO receipt cue.

Commit `719bc48` (this round):
- **T1 complete**: `src/bench.ts` — for a legacy file with `assumedPriceUsdPerMillion` absent, `summarize` sets all cost medians (summary and paired) to null, and `appendRun` refuses every merge with "Benchmark has no recorded price assumption. Delete bench/results.json and rerun the benchmark." without writing the file. A test in `src/bench.test.ts` builds a fully metered legacy pair (identical 100/10 usage, one priced chat each, non-null costs, field absent) and asserts usage is kept, paired/summary cost medians are null, the demo shows cost `n/a`, and `appendRun` throws for both an unset and a set current assumption while the file stays byte-identical. Files with explicit null or an explicit number keep the prior rules.
- **T2**: README "The traces" and SUBMISSION "How I Traced My Agent with Sentry" qualify span fields: start-time vs conditional attributes, root output/turns/stop only on a returned outcome, response fields only on a reply, usage only on reported counts, cost only when priced, pacing aborts before fetch, retry numbering (1, 2, 3), cache hits and local rejections as tool spans, thrown attempts with error status and no result.
- **C2–C7 and numeric cross-check**: README, SUBMISSION and DEMO rewritten for scope/outcomes (C2), validation/cache/concurrency (C3), counts/timing/limits (C4), ledger envelope rows/receipt (C5), prices/unavailable metrics/aggregate cards (C6), external claims/draft status/placeholders (C7), and the 3.2–4.4 KB runbook sizes, rejected first `fetch_runbook(db)` call, checkout 62% prompt, inclusive 40% rule and upward rounding. `src/demo/build.ts` copy changed accordingly (title, cards, "first eligible pair", footer).
- Configuration/merge paragraph in README lists the assumed rate as a merge check and describes legacy-file behavior; DEMO and SUBMISSION repeat it.

## Required checks

1. Verify each item above against the code and the test that proves it; PASS/FAIL with `file:line` and what the test asserts.
2. Re-read `README.md`, `SUBMISSION.md` and `DEMO.md` once more for any sentence the code contradicts and any number that is neither reproducible by a fixture/test nor a `⟦...⟧`/`<n>`/`<runId>` placeholder. List each remaining one with the smallest correction.
3. Confirm `git status` is clean apart from `AUDIT6.md` and `git ls-files -- bench/results.json runs/ demo/index.html` is empty.
4. State whether the six original defects from `docs/audit-prompt-2.md:11–16`, the A–F follow-ups, and the round 3, 4 and 5 items are closed.

## Verdict

`PASS` or `FAIL` for this scope: the six original defects, A–F, the round 3, 4 and 5 items, and document/code agreement. `PASS` requires that no document states something the code does not do, and that every remaining gap (hosted benchmark, Sentry screenshots for a full agent run, demo URL, video) is written down as external evidence. Missing external evidence itself is not a FAIL reason. If you return `FAIL`, every remaining item must be a concrete correction, not a general worry, and you must say how much of the substance score it costs.

Write `AUDIT6.md` with the per-item table, the remaining corrections (if any), the external evidence list and a substance score /100 on the same three equal criteria as `AUDIT1.md:88–96`.
