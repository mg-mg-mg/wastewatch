# Independent audit round 3 — WasteWatch

You are an independent auditor. **Do not modify any source, test or document.** Your only new file is `AUDIT3.md` at the repository root. You may run read-only commands and the four gates (`bun test`, `bun run typecheck`, `bun run lint`, `bun run fmt:check`) with `PATH=/workspace/.tools/bin:$PATH` and `GOMAXPROCS=1 GOGC=30`. No network calls, no browser.

Repository: `/workspace/projects/wastewatch`.

## Context

`AUDIT1.md` failed the project. `AUDIT2.md` re-audited commit `19a5b8d` and failed items 2 and 6, and listed four comparison risks. Commit `46b365d` (plus the doc edits in it) claims to close them:

- **A** a failed read can no longer make the first successful result a duplicate (only a successful result seeds or matches a duplicate).
- **B** only a chat span that produced a response is charged, at most once per turn, and the loose matching paths (flat-JSON substring, source-id-only) are gone.
- **C** the audit report separates `measured:` tokens coverage, `calculated:` cost from published prices, and the `estimated waste:` line.
- **D** `WASTEWATCH_ASSUME_PRICE` has one meaning (USD per million input tokens; output 3×), and an assumed price is marked `gen_ai.cost.assumed=true`.
- **E** comparisons use only pairs that are completed, flushed and fully metered; `appendRun` refuses a merged file whose model, endpoint or temperature differ.
- **F** each benchmark cell has a whole-run deadline; a failed record keeps its attempted turns.
- **Docs**: the audit example in `README.md` is a possible shape, the config table and no-egress wording match the code, `DEMO.md` no longer scripts an impossible retry sequence or a measured cost, `SUBMISSION.md` describes the waste shapes as what the detectors find rather than what a run observed, `spec.md`/`DESIGN.md` are marked as design targets, and `bench/results.json` is untracked.

## Required checks

1. For each of A–F and the doc group, state PASS/FAIL with `file:line` evidence and name the test that proves it, plus what that test actually asserts. Read the tests; a passing test that asserts nothing relevant is a FAIL for that item.
2. Try to break the accounting yourself. Construct at least these counterexamples from the code and say the result:
   - a call that fails, then the same arguments succeed under a new id, delivered once;
   - a chat attempt that recorded input but produced no response (network/HTTP failure) before a successful turn;
   - two attempts in one `wastewatch.turn` that both carry the same result;
   - a cache-hit reference matched only by a source call id;
   - a v0 run whose answer comes immediately with no tool call (does any finding claim waste? does the report print a share?).
3. Re-check the `AUDIT2.md` "Recheck of the surrounding claims" table for anything the fix commit changed, and the four "Additional defects and comparison risks" items. Say what is now supported, still unsupported, or no longer claimed.
4. Confirm the version-control state: `git ls-files -- bench/results.json runs/ demo/index.html` must be empty, `git status` clean, no credential or DSN secret in the tracked tree.
5. Check the documents against the code one more time: every number in `README.md`, `SUBMISSION.md`, `DEMO.md` must be either reproduced by a test/fixture in the repo or a `⟦...⟧` marker. List any number that is not.

## Verdict

Write `AUDIT3.md` with a `PASS` or `FAIL` verdict **for this scope**: the six original defects, A–F, and the document/code agreement above. `PASS` requires that no document in the repo states something the code does not do, and that every remaining gap (hosted benchmark, Sentry screenshots for a full run, public demo URL, video) is written down as external evidence rather than presented as done. The known external blockers are unchanged: the free-tier key the project tried is invalid, the keyless default endpoint rejects this prompt size, and nothing is published.

Include: per-item table with evidence, any new defect (a fix that introduced a regression counts), the remaining external evidence with the exact command or capture that would close it, and a substance score /100 on the same three criteria as `AUDIT1.md`, assuming the missing screenshots and demo are supplied later.

Be concrete and cite lines. Do not soften a real defect because it was requested; do not invent one to look thorough.
