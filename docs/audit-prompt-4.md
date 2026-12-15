# Independent audit round 4 — final check

You are an independent auditor. **Do not modify any source, test or document.** Your only new file is `AUDIT4.md` at the repository root. Read-only commands and the four gates (`bun test`, `bun run typecheck`, `bun run lint`, `bun run fmt:check`) with `PATH=/workspace/.tools/bin:$PATH GOMAXPROCS=1 GOGC=30`. No network, no browser.

Repository: `/workspace/projects/wastewatch`, commit `b202a94`.

## What changed since your round 3 (`AUDIT3.md`)

- **B** The source-id branch is gone: a delivery counts only when the chat input carries the tool's result text itself, and a test asserts that a bare `"c1"` charges nothing while the full cache reference string charges once.
- **Write tools** get `wastewatch.read_only=false` (reads get `true`); duplicates and context bloat consider read-only spans only, with a test for two identical `post_timeline` writes.
- **E** `ModeSummary` gained `meteredRuns`, `pricedRuns`, `pairedRuns`; `Results` gained a `paired` block computed over fixture+repetition pairs common to both modes, with cost only when every paired run is priced; the CLI bench table and the demo show `n/a` instead of an unpaired delta.
- **Guard and budgets** are now exercised through `runAgent` with a scripted double (two identical failures stop v1, five stop v0, `maxTurns: 1` and a low `maxInputTokens` each stop with the matching `wastewatch.budget_exceeded` value).
- **Egress** `Sentry.init` sets `tracePropagationTargets: []`; a stubbed-fetch test asserts no `sentry-trace` or `baggage` header on the model request.
- **Docs** were corrected: the audit example is arithmetically consistent with the current formatter, the `cell` script exists, `.env.example` no longer promises a signup-free benchmark, `DEMO.md` no longer scripts five attempts, `SUBMISSION.md` matches the shipped faults (three injected failures → v0 answers on attempt four).

## Required checks

1. Verify each change above against the code and the test that proves it. State PASS/FAIL per item with `file:line`, and say what the test actually asserts.
2. Re-run the round 3 counterexamples (failure then success under a new id, recorded input without a response, two attempts in one turn, bare reference, immediate final) and say the result now.
3. Check the documents once more for a number the code cannot produce and for a claim the code contradicts. `README.md`, `SUBMISSION.md`, `DEMO.md` must be reproducible by a test/fixture or carry a `⟦...⟧` marker.
4. Confirm `git status` is clean and `git ls-files -- bench/results.json runs/ demo/index.html` is empty.

## Verdict

`PASS` or `FAIL` **for this scope**: the six original defects, A–F, the two round-3 code items, and document/code agreement. `PASS` requires no document states something the code does not do, and every remaining gap (hosted benchmark, Sentry screenshots for a full run, demo URL, video) is written down as external evidence. Do not downgrade for the missing external evidence itself; do downgrade for any claim that presents it as done.

Write `AUDIT4.md`: per-item table, any new defect, the external evidence still needed with the exact command or capture, and a substance score /100 on the same three criteria as `AUDIT1.md`, assuming the missing screenshots and demo are supplied later.
