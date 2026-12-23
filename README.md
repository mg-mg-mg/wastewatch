# WasteWatch

**WasteWatch attempts synthetic incident triage and estimates repeated input from local Sentry spans.**

Demo: https://mg-mg-mg.github.io/wastewatch/

The benchmark compares two fixed policies, v0 and v1, on the same fixtures, requested model and
starting prompt. Each run starts with its policy already selected. Later history and the model
returned by the endpoint can differ. A post-run audit links four kinds of findings to span IDs. A finding can
help explain a difference between runs, but it cannot establish how many tokens a change would save.

```
synthetic incident → agent loop → Sentry SDK transport → Sentry (with DSN)
                                          │
                                          └→ local envelope ledger → audit
```

## Setup

Use Bun 1.4.5 and configure a model endpoint before running the agent. The client posts JSON to
`<base URL>/chat/completions` with `model`, `messages` and `temperature`. The endpoint must return a
non-streaming JSON response with a nonblank `model` and a `choices` array whose first entry has
string `message.content` and nonblank `finish_reason`. The optional `usage` must be null or an
object with nonnegative integer `prompt_tokens` and `completion_tokens`.

Allow room for a roughly 1.5 KB system prompt, the incident and growing history, including large
runbooks of roughly 3.2–4.4 KB. In an earlier external trial, the default endpoint paced anonymous
requests and rejected large prompts. Check your provider's limits and credentials.

```bash
bun install
export WASTEWATCH_BASE_URL='<base URL without /chat/completions>'
export WASTEWATCH_MODEL='<model id>'
export WASTEWATCH_API_KEY='<bearer key if required>'
export SENTRY_DSN='<project DSN for remote tracing>'
```

Leave `SENTRY_DSN` unset for local capture only. The model still receives the prompt and history.
With a DSN, the transport also forwards envelopes to Sentry. Check Agent Tracing availability for
your project. Developer plan access was an external observation and may change.

## Quickstart

```bash
bun run run --fixture api-db-pool --mode v1-hardened
bun run run --fixture api-db-pool --mode v0-naive

# Substitute a runId from the JSON output.
bun run audit --run '<runId>'

# Back up any results you want to keep. This replaces bench/results.json.
bun run bench --reps 3
bun run demo        # writes demo/index.html, no server needed
```

## What the agent does

The model can request four local tools. All incident data is synthetic.

| tool | what it returns |
| --- | --- |
| `search_logs(service, query)` | matching timestamped fixture log lines |
| `service_health(service)` | status and a health observation |
| `fetch_runbook(service)` | the full runbook, with one large book per fixture (roughly 3.2–4.4 KB) |
| `post_timeline(service, note)` | `ok` after appending a note to the run's in-memory timeline |

The prompt requests one JSON object per turn with one tool call or a final answer. Each line below
illustrates a possible response.

```jsonl
{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"api"}}]}
{"action":"final","answer":"Check the database pool."}
```

The parser can extract a JSON object from fenced text and accepts multiple calls. Validation runs
before execution and again after fault injection. One invalid call prevents the whole batch from
executing. A runtime tool error does not roll back other calls. Both modes append a correction
request for ordinary argument errors. In the API fixture, the first matching `fetch_runbook(db)`
call in a valid batch is rejected because the fixture injects a malformed argument. A subsequent
successful read is needed to get the book.

## The traces

[Manual instrumentation](src/telemetry/spans.ts) sets `gen_ai.operation.name`,
`gen_ai.conversation.id` (the run ID), `wastewatch.run_id` and `wastewatch.mode` on the three
manual AI span types. Chat and tool spans also carry `wastewatch.turn` and `wastewatch.attempt`.

| span and operation | set at start | conditional fields |
| --- | --- | --- |
| `invoke_agent wastewatch` · `gen_ai.invoke_agent` | `gen_ai.agent.name`, incident in `gen_ai.input.messages` | Only a returned outcome, including an early stop, adds `gen_ai.output.messages`, `wastewatch.turns` and `wastewatch.stop_reason`. |
| `chat <model>` · `gen_ai.chat` | `gen_ai.request.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.tool.definitions` | A reply adds `gen_ai.response.model`, `gen_ai.output.messages` and `gen_ai.response.finish_reasons`. Reported counts add `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`. Pricing those counts adds `gen_ai.cost.total_tokens`. |
| `execute_tool <tool>` · `gen_ai.execute_tool` | `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `wastewatch.call_id`, `wastewatch.call_index`, `wastewatch.read_only` | Returned results add `gen_ai.tool.call.result`. Cache hits and local rejections also produce tool spans. |

A chat span covers one model attempt, which can abort during pacing before any fetch. The first
attempt is 1. Retries on the same turn get separate spans numbered 2 and, if needed, 3. A thrown
chat or tool attempt gets error status and `error.type` without a result. Chats flag missing
response, usage or price coverage in `wastewatch.coverage_missing`.

Chat costs use the returned model and the [per-million price table](src/telemetry/cost.ts), falling
back to a configured assumption for unknown models. Only chats priced by that fallback carry
`gen_ai.cost.assumed=true`. Plain `run` JSON sums available chat costs in `costUsd`, including any
assumptions, without a flag or coverage count. It returns null if no chat was priced.

## What changed between v0 and v1

| behaviour | v0 naive | v1 hardened | where to check |
| --- | --- | --- | --- |
| identical read | execute again | after a successful read, return a reference to the source call | `wastewatch.cache_hit=true`, `wastewatch.source_call_id` |
| first matching malformed-argument injection | five local spans for the same rejection, attempts 1–5, no correction instruction | one rejection and an appended correction instruction, visible in chat input if another chat runs | `wastewatch.rejected`, `error.type=invalid_tool_args`, `wastewatch.repair_instruction` |
| same tool, arguments and final error | stop after five failed logical calls | stop after two failed logical calls | `wastewatch.failure_count`, `wastewatch.stop_reason=loop` |
| valid batch, including writes | dispatch serially | dispatch together with `Promise.all` | verify actual overlap from sibling start and end timestamps |
| fixture tool 429 | up to five attempts per call without a configured delay | up to two attempts per call with a configured 500 ms wait before retry | `wastewatch.attempt`, `error.type` |
| turn and input budgets | neither cap | allow at most eight turns and stop if cumulative reported input exceeds 60,000 tokens | `wastewatch.budget_exceeded` |

Both modes retain the original payload in history. v1 can also wait for a matching in-flight read
and reuse its success. Writes bypass the cache. One logical call can produce multiple attempt spans
but counts once toward the failure guard if it fails. The guard checks after the batch. A later
chat can receive the final error summary. v0 can also stop on invalid JSON or a missing or unsupported
action. Both modes are subject to timeouts. The standalone `run` command sets a 180,000 ms agent
deadline.

## The audit

The SDK transport writes one reserialized envelope per row to `runs/<runId>/ledger.jsonl`. One
envelope may contain many spans. `bun run audit --run '<runId>'` normalizes spans and deduplicates
them by trace and span ID. This excerpt shows the format for full usage coverage and a common
table rate. The first two findings are examples. Replace the placeholders with actual values.

```
WasteWatch audit
spans: <n> · model calls: <n> · tool calls: <n> (failed <n>, cache hits <n>)
measured: input <n> tokens from <n> of <n> model calls · output <n> tokens
calculated: cost $<n> from published per-million prices for <n> of <n> model calls
estimated waste: <n> tokens (share: <n>% of measured input) · $<n> at $<n>/M input tokens

1. [duplicate_tool_call] <n> tokens est.
   search_logs was called again with identical arguments. Its result of <n> estimated tokens appeared in <n> later model call(s).
   spans: <span id>, <span id>
2. [retry_storm] 0 tokens est.
   search_logs had <n> consecutive failed attempts during retries, adding <n> ms of wall time.
   spans: <span id>, <span id>
```

- **Measured usage** sums provider counts. The model and tool counts include separate spans
  for retries. The share is `n/a` without chats or with missing usage. Fully reported zero input gives 0%.
- **Calculated cost** includes recorded costs only for returned models in the table and shows
  coverage, or `n/a` if none qualify.
- **Estimated repeated input** uses result length in characters divided by four, rounded up. The
  audit looks for exact tool responses in later chat inputs with replies and counts each matching
  turn once per result. `duplicate_tool_call` counts deliveries of a repeated successful uncached
  read. `context_bloat` skips those duplicates and counts deliveries after the first when the
  estimate is at least 40% of the next responding chat's positive reported input.
- **Estimated dollars** appear on the CLI waste line only when the returned models resolve to one
  common input rate at audit time. With no returned model, the CLI uses the configured assumption
  if available. The HTML example audits omit this conversion.

A `retry_storm` reports at least two consecutive failed retries within one call and the elapsed
milliseconds from the first failed retry's start to the last one's end. The shipped 429 faults
target `service_health(api)` in API and `search_logs(payment, "429")` in checkout. On the first
matching v0 execution, attempts 1–3 fail and 4 succeeds. Only retries 2–3 form the storm. With
one call per turn, v1 exhausts its first matching call after two failed attempts.

A `failed_tool_loop` groups two or more failed tool spans with the same tool and error in a trace,
even across different arguments. It reports failures and intervening chats. The three failed 429
attempts above can produce this finding too, even though the logical call succeeds. Both findings
add zero estimated tokens. The formatter lists up to four span IDs per finding.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `SENTRY_DSN` | empty | Sentry project DSN for forwarding |
| `WASTEWATCH_BASE_URL` | `https://text.pollinations.ai/openai` | base URL for the text response format above |
| `WASTEWATCH_MODEL` | `openai-fast` | requested model ID |
| `WASTEWATCH_API_KEY` | empty | bearer token when required |
| `WASTEWATCH_TEMPERATURE` | `0.2` | sampling temperature |
| `WASTEWATCH_ASSUME_PRICE` | unset | fallback USD per million input tokens for models outside the table, with output at 3× that rate |
| `WASTEWATCH_MIN_INTERVAL_MS` | `0` | spacing between model request starts in this process |
| `WASTEWATCH_RUN_TIMEOUT_MS` | `300000` | benchmark agent deadline in ms, excluding setup, SDK flush and file processing |

`bun run bench` replaces `bench/results.json`. `bun run cell` runs one cell, then merges it,
replacing any entry for that fixture, mode and repetition. The requested model, endpoint (including
the base URL fingerprint), temperature and assumed rate must match. The header records
`assumedPriceUsdPerMillion` as a number (including zero) or explicit null for no assumption.
Legacy files missing the field retain runs and usage, but all cost medians are null and merges are
refused. Back up the file, delete it and rerun to resume with known pricing.

## Results

<!-- RESULTS:START -->
Across 8 fully metered pairs, **median input tokens per run fell 43% from v0 to v1**.
The [demo](https://mg-mg-mg.github.io/wastewatch/) shows the results from `bench/results.json`.
Run `bun run demo` to rebuild `demo/index.html` from those results and the local span ledgers.

The hosted benchmark covered 3 fixtures × 2 modes × 3 repetitions (18 runs) with
`gemini-3.1-flash-lite` via `https://generativelanguage.googleapis.com/v1beta/openai` at
temperature 0.2 with a Sentry DSN. All 18 runs completed with a final answer and a successful
SDK flush. Every chat reported usage in 8 of 9 v0 runs and all 9 v1 runs.

| Across the 8 pairs | v0 naive | v1 hardened |
| --- | ---: | ---: |
| Median input tokens per run | 4,521 | 2,578 |
| Median cost per run | $0.00136 | $0.00082 ($0.00054 less) |
| Median wall time per run | 27,660 ms | 14,146 ms |
| Total failed tool spans | 24 | 9 |
| Total cache hits | 0 | 0 |
| Median output tokens per run | 144 | 120 |
| Median fixture facts matched (of 3) | 1 | 1 |

Median input tokens per run (v0 → v1) by fixture were 4,521 → 2,578 for `api-db-pool` (r1 to r3),
4,781 → 4,133 for `checkout-429` (r1 to r3) and 1,617 → 1,617 for `search-index` (r2 and r3).

A comparison pairs the same fixture and repetition only when both runs completed
with a final answer, the SDK flush succeeded and every recorded chat reported usage (at least one
chat per run). Answer scoring counts normalized substring matches against fixture facts. Review
the answers before drawing conclusions about diagnosis.

The demo cards show the percentage change in median input, dollar change in median cost,
wall-time medians and total failed tool spans across all eligible pairs. For an even sample,
the benchmark takes the lower middle value as the median. The first pair supplies only the
example traces and audits.

Without pairs the comparisons show `n/a`. A change from zero median input to a nonzero value
also gives `n/a` for the percentage. Paired cost requires complete pricing across both sides
and an explicit null assumption. Any configured rate, including zero, suppresses paired cost
even if all models have table prices.
<!-- RESULTS:END -->

## Project layout

```
src/
  agent/      loop.ts (turn loop, JSON protocol), modes.ts (v0/v1 policies), tools.ts
  audit/      detect.ts (four detectors), report.ts (human output)
  telemetry/  instrument.ts, spans.ts (gen_ai contract), ledger.ts (transport tee), cost.ts
  model/      client.ts (chat completions, pacing, at most one fetch per attempt)
  fixtures/   three synthetic incidents with injected faults and expected facts
  bench.ts, index.ts, demo/build.ts
```

## Evidence and limits

- Run `bun run check` for type checking, lint, formatting and local tests. An SDK warning about
  missing diagnostics-channel injection establishes only that injection was absent. In a prior
  external Bun 1.4.5 experiment, OpenAI client auto-instrumentation showed only an `http.client`
  span. This repository instruments the agent directly.
- A separate manual-instrumentation spike reportedly showed spans and conversation replay in Sentry.
  That external observation supplies no evidence of delivery for these benchmark runs. To establish
  receipt, show matching trace and span IDs in Sentry alongside the local IDs. The ledger and a
  successful flush alone cannot establish receipt, and flush can succeed without a DSN.
- Check dashboard titles, replay and widget contents against captures from the selected runs.
  Fenced calls can execute while serializing as text in the message attributes.

## License

MIT.
