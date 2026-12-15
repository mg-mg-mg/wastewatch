# Independent audit round 2 — WasteWatch

You are an independent auditor. **Do not modify any file in the repository.** Your only output is `AUDIT2.md` at the repository root. You may run read-only commands and the four gates (`bun test`, `bun run typecheck`, `bun run lint`, `bun run fmt:check`) with `PATH=/workspace/.tools/bin:$PATH` and `GOMAXPROCS=1 GOGC=30`. Do not call any network endpoint and do not press anything on a website.

Repository: `/workspace/projects/wastewatch` (Bun + strict TypeScript + `@sentry/bun` 11.27.0).

## What you are auditing

`AUDIT1.md` (in the repo) failed the project at 60/100 and named six defects:

1. `wastewatch.cache_hit` is written as a boolean but the audit reads the string `"true"`, so no cache hit is ever counted; and a cache hit re-sends the full payload, so v1 saves nothing.
2. The four detectors double-count the same tokens and charge re-sends that never happened (`duplicate_tool_call` counts a repeat even with no later chat, `retry_storm` counts failed attempts that never reached the model, `context_bloat` charges the first delivery, `failed_tool_loop` sums chat input tokens that other findings also claim).
3. v1's 429 backoff never runs: `retries429 = 1` is the total attempt count, so one attempt and no sleep.
4. A fault-injected malformed call gets the ordinary results message, so v1 never delivers the repair instruction the docs promise.
5. One `gen_ai.chat` span wraps up to three HTTP retries, breaking "one chat span per model call"; and `bench` retries while the CLI `run` path does not.
6. Documents carry unverified numbers and placeholders, and several claims were not supported by the code (ledger bytes are not "exactly what was sent", cost is calculated but labelled measured, "nothing leaves the machine", "five immediate vs one with backoff", budget checked only after overspending, provider hard-coded to `openai`, benchmark pooling failed runs, p95 labelled median, demo pairs not matched, raw endpoint URL persisted).

Commit `19a5b8d` claims to fix all six. Your job is to verify that claim against the code, not against the commit message.

## Required checks

For each item 1–6, state PASS/FAIL for that item alone, with `file:line` evidence from the current tree and the test that proves the behaviour. Where a test exists, name it and say what it actually asserts (read it; a test can pass while proving nothing). Where the claim is only in a document, check the document's wording against the code.

Then re-check the parts of `AUDIT1.md` that the fix commit touched indirectly and say whether they are now supported, still unsupported, or no longer claimed:

- the `gen_ai` span contract table in `README.md` / `SUBMISSION.md` (one chat span per HTTP attempt, `wastewatch.turn`/`attempt` placement, provider naming, requested vs returned model, calculated vs measured cost)
- "the batch is validated before anything runs"
- the ledger description (`runs/<runId>/ledger.jsonl`)
- the audit report's measured/estimated separation and the `input N tokens from M of K model calls` line
- benchmark integrity: completion and flush recorded, failed runs excluded from medians, pooled p95, redacted endpoint/errors, demo examples paired by fixture and repetition
- whether `bench/results.json`, `runs/` and `demo/index.html` are excluded from version control and whether any credential, DSN secret or raw endpoint is committed

## Known limits you must score honestly, not fix

These are outside the fix commit and the repository cannot supply them by itself. Score them as missing evidence, and list them as blocking publication (not as code defects):

- no benchmark numbers against a hosted model (the free-tier key the project tried is invalid, and the keyless default endpoint rejects a prompt this size);
- no Sentry screenshots or trace links for a full agent run (a manual-instrumentation spike did reach the project `mg-agent-lab` / `wastewatch`, but that evidence lives in Sentry, not in the repo);
- no demo video and no public repository URL yet;
- `SUBMISSION.md` keeps `⟦...⟧` markers for values that need a real run. Judge whether each remaining marker is a measurement that the repo's own `bun run bench` will produce, and whether the post contains any number or claim that is NOT backed today.

## Verdict

Write `AUDIT2.md` with:

- **Verdict**: `PASS` or `FAIL` for the scope above. Use `PASS` only when all six defects are fixed in the code with a test that proves each, no document in the repo states something the code does not do, and every remaining gap is written down as external evidence rather than presented as done.
- Per-item table with evidence.
- A list of any new defects you found (a fix that introduced a regression counts).
- The evidence still missing before this can be published, each with the exact command or screenshot that would close it.
- A substance score out of 100 on the same three criteria as `AUDIT1.md` (meaningful use of Sentry Agent Tracing, clarity, originality), assuming the missing screenshots and demo are supplied later.

Be concrete and cite lines. Do not soften a real defect because the fix was requested; do not invent a defect to look thorough.
