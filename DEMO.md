# Demo script (3 minutes)

## Before recording

From the repo root, follow [Setup](README.md#setup). Use a model endpoint that returns text in
`choices[0].message.content` and reports usage. Keep credentials out of the recording. Back up
any results you want to keep before running the benchmark.

```bash
bun install
export SENTRY_DSN='<project DSN for remote tracing>'
export WASTEWATCH_BASE_URL='<base URL without /chat/completions>'
export WASTEWATCH_MODEL='<model id>'
export WASTEWATCH_API_KEY='<bearer key if required>'
bun run bench --reps 3      # replaces bench/results.json
bun run demo                # open demo/index.html locally in a browser
```

Check the recorded runs and coverage in `bench/results.json`. A pair needs the same fixture and
repetition, a final answer and successful SDK flush in both modes, and usage on every recorded
chat (at least one per run). Use the first eligible pair for the example traces and audits.
Copy its run IDs from the page into `V0_RUN_ID` and `V1_RUN_ID`. Open the corresponding Sentry
traces and any available Conversations replay. Choose cues that fit the time and the evidence.

- With no eligible pairs, all four comparisons show `n/a`. Even with pairs, a change from zero
  median input to nonzero gives `n/a` for the percentage.
- Paired cost requires every chat in every pair to be priced and the saved
  `assumedPriceUsdPerMillion` to be explicitly null. A configured rate (even zero) or a missing
  field gives `n/a`. Older files missing the field retain usage but refuse merges. The `cell`
  merge checks requested model, endpoint, temperature and assumed rate.

## 0:00–0:15 · The comparison

Show the four cards at the top of the page.

> WasteWatch attempts synthetic incident triage and estimates repeated input from local spans.
> We compare two fixed policies with the same fixtures, requested model and starting prompt.
> Later history and returned models can differ.

Read the v0 to v1 change in median input, dollar change in median cost, wall-time medians and
failed tool span totals (`<n> → <n>`) across **all eligible pairs**. The first pair alone supplies
the example traces below.

## 0:15–0:50 · One incident

Show the v0 incident and the model's actual choices. If captured, read the conversation title
and point to a tool call and reported usage. A fenced tool request can execute while appearing
as text in the serialized messages. Check the answer against the fixture. The score counts
normalized substring matches and a final answer can still be wrong.

The prompt requests one JSON object with one tool call or a final answer. The parser also accepts
batches. One validation failure blocks execution of the whole batch. Runtime errors can leave
other calls executed. Both modes request correction for ordinary argument errors.

## 0:50–1:40 · Inspect v0

Pick examples visible in the trace.

- For `duplicate_tool_call`, compare successful uncached reads with identical arguments. Find
  the repeat's exact result in later chat inputs that got replies.
- The API and checkout fixtures inject three tool 429s. On the first matching execution in v0,
  attempts 1–3 have `error.type=429` and attempt 4 succeeds. Only retries 2–3 form the storm.
  Show the Tool Errors widget only if the capture supports the count.
- Large fixture runbooks are roughly 3.2–4.4 KB. In the API fixture, the first matching
  `fetch_runbook(db)` in a valid batch is rejected. Look for a later successful read.
  `context_bloat` skips results already counted as duplicates. It counts deliveries after the
  first when the result estimate is at least 40% of the next responding chat's positive reported
  input. The estimate divides character count by four, rounds up and counts each matching
  responding turn once per result.

## 1:40–2:20 · Check the audit

```bash
bun run audit --run "$V0_RUN_ID"
bun run audit --run "$V1_RUN_ID"
```

Read the measured usage and coverage, calculated cost, estimated repeated input and any finding
with its span IDs. A `retry_storm` reports consecutive failed retries and elapsed milliseconds.
A `failed_tool_loop` reports failures and intervening chats. Both add zero estimated tokens.
A later chat can receive a final tool error summary.

Explain that fallback-priced chats carry `gen_ai.cost.assumed=true`. Plain `run` JSON sums
available costs without that flag. The audit's calculated line covers recorded costs for models
in the price table. The CLI converts the estimate to dollars only at a common input rate
resolved at audit time. With no returned models it can use the configured fallback.

> The SDK transport writes one reserialized envelope per ledger row. An envelope can contain
> many spans. The audit normalizes them and removes duplicates by trace and span ID.

Show a local trace ID from `runs/<runId>/ledger.jsonl` and the finding's span IDs alongside
matching IDs in Sentry to establish receipt for those spans. A local flush alone cannot do that.

## 2:20–3:00 · Compare v1

Switch to the v1 trace. Choose the differences the pair actually shows.

- After a successful read, look for `wastewatch.cache_hit=true` on an identical read and
  `wastewatch.source_call_id` pointing to the original. The hit returns a reference. Both
  policies keep the original payload in history.
- On the first matching malformed-argument injection, v0 records five spans for the same local
  rejection, attempts 1–5. v1 records one rejection with `wastewatch.repair_instruction=true`
  and appends an instruction. Show it in the next chat's input if another chat runs.
- For a tool 429, v0 allows up to five attempts per call without a configured delay. v1 allows
  up to two with a configured 500 ms wait before retry. The separate failure guard checks after each
  batch for five failed logical calls in v0 or two in v1 with the same tool, arguments and error.
- v1 dispatches any valid batch together, including writes. Check sibling start and end timestamps
  for actual overlap. v0 dispatches serially.

Close with the observed stop reasons. v1 allows eight turns and stops if cumulative reported
input exceeds 60,000 tokens. v0 also has protocol stops and timeouts. The default 300,000 ms
benchmark deadline covers agent work in either mode, excluding setup, SDK flush and file processing.

## Video

Record at 1280×720. Caption each step if recording without audio. Keep the terminal and remote
trace together for the ID comparison. Describe only the local evidence if remote IDs are unavailable.
