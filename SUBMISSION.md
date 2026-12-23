---
title: "WasteWatch: an agent that audits its own Sentry traces"
published: false
tags: devchallenge, sentrychallenge
---

_This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)_

## What I Built

WasteWatch is an on-call triage agent that sends every model call, tool call and token count to Sentry Agent Tracing, then reads its own spans back to estimate repeated input. I ran the same three synthetic incidents 18 times under two fixed policies, v0 and v1. Across the eight fully metered pairs, median input tokens per run fell from 4,521 to 2,578 (43% less) and median cost per run fell from $0.00136 to $0.00082, while failed tool spans fell from 24 to 9.

In the checkout fixture, success drops to 62% at 09:41 UTC. The model can search logs, check service health, read a runbook and post a timeline note. All four tools operate locally. The benchmark checks the answer for normalized substrings from the fixture, so even a completed run needs human review for accuracy.

After the run, the SDK transport writes one reserialized envelope per ledger row. An envelope can contain many spans. The audit normalizes them, deduplicates by trace and span ID and links each finding to the relevant spans.

The benchmark compares two fixed policies on the same fixtures, requested model and starting prompt. Each run starts with v0 or v1 already selected. Later conversation history and the model returned by the endpoint can differ.

## Demo

- Static demo page, no login needed: https://mg-mg-mg.github.io/wastewatch/ (the four headline comparisons, the metric table, and the v0 and v1 span waterfalls with their audit output for the first paired run)
- Source code under the MIT license: https://github.com/mg-mg-mg/wastewatch

To reproduce locally, use Bun 1.4.5 with the pinned `@sentry/bun` 11.27.0. Set `WASTEWATCH_BASE_URL`, `WASTEWATCH_MODEL`, `WASTEWATCH_API_KEY` if required, and `SENTRY_DSN` for remote traces. The client appends `/chat/completions` and expects a non-streaming JSON response with a nonblank `model` and a `choices` array whose first entry has string `message.content` and nonblank `finish_reason`. The optional `usage` must be null or an object with nonnegative integer `prompt_tokens` and `completion_tokens`.

Allow for a roughly 1.5 KB system prompt plus the incident and growing history. The default endpoint limited anonymous requests in an earlier external trial. Developer plan access to Agent Tracing was also an external observation. Check current limits and plan access. Back up existing results before running `bun install`, `bun run bench --reps 3` and `bun run demo`. The benchmark replaces the results file. For incremental runs, `cell` checks the requested model, endpoint, temperature and assumed rate before merging. Older files missing the assumption retain usage but cannot be merged and have no cost medians.

## How I Traced My Agent with Sentry

In a prior external experiment on Bun 1.4.5, OpenAI client auto-instrumentation showed only an `http.client` span. The SDK warning about missing diagnostics-channel injection establishes only that injection was missing. I used [manual instrumentation](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/) here. A separate external spike showed spans and conversation replay. To verify receipt for a benchmark run, match its local trace and span IDs in Sentry. Even a local-only run can flush successfully.

The three manual AI span types share `gen_ai.operation.name`, `gen_ai.conversation.id` (the run ID), `wastewatch.run_id` and `wastewatch.mode`. Chat and tool spans include `wastewatch.turn` and `wastewatch.attempt`.

- `invoke_agent wastewatch` (`gen_ai.invoke_agent`) wraps the loop and records the incident in `gen_ai.input.messages`. Only a returned outcome adds `gen_ai.output.messages`, `wastewatch.turns` and `wastewatch.stop_reason`. That output may be a partial answer.
- `chat <model>` (`gen_ai.chat`) covers one model attempt, including pacing, which can abort before fetch. Attempt 1 and any retries (2 and possibly 3) have separate spans on the same turn. Each starts with `gen_ai.request.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`, `gen_ai.input.messages` and `gen_ai.tool.definitions`. A reply adds `gen_ai.response.model`, `gen_ai.output.messages` and `gen_ai.response.finish_reasons`. Only reported counts populate `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`.
- `execute_tool <tool>` (`gen_ai.execute_tool`) records `gen_ai.tool.name` and `gen_ai.tool.call.arguments` for execution attempts, cache hits and local rejections. A returned result adds `gen_ai.tool.call.result`. Thrown chat and tool attempts get error status and `error.type` without a result.

A chat with usage and a price gets `gen_ai.cost.total_tokens` in USD. The returned model's table price takes precedence. For an unknown model, `WASTEWATCH_ASSUME_PRICE` sets USD per million input tokens and output costs three times that rate. Only fallback-priced chat spans get `gen_ai.cost.assumed=true`. Plain `run` JSON sums available costs without that flag and returns `costUsd: null` if none were priced. The audit's calculated line includes recorded costs only for models in the table. The CLI converts repeated input to dollars only when returned models resolve to one common input rate at audit time. Without returned models it can use the configured fallback.

## What the Traces Showed

### How it performs

I ran the three-fixture × two-policy × 3-repetition matrix (18 cells) with `WASTEWATCH_MODEL=gemini-3.1-flash-lite` at `https://generativelanguage.googleapis.com/v1beta/openai`, temperature 0.2, and a Sentry Developer project DSN. All 18 recorded runs completed with a final answer and a successful SDK flush, and all 18 conversations appear in Sentry. Usage was reported on every recorded chat in 8 of 9 v0 runs and in all 9 v1 runs; the one v0 run with a chat reply missing usage is excluded from the comparisons below. Every chat in the metered runs was also priced from the per-million table (`gemini-3.1-flash-lite`: $0.25/M input, $1.50/M output, paid-tier list price; the key itself was free-tier). No fallback price assumption was set (`assumedPriceUsdPerMillion: null`), so paired cost is computed. Eight eligible fixture and repetition pairs remain: `api-db-pool` r1 to r3, `checkout-429` r1 to r3 and `search-index` r2 and r3.

Across the 8 eligible pairs, the v0 → v1 changes are: median input tokens per run 4,521 → 2,578 (43% less); median cost per run $0.00136 → $0.00082 ($0.00054 less); median wall time 27,660 ms → 14,146 ms; total failed tool spans 24 → 9; total cache hits 0 → 0; median output tokens 144 → 120; and the median number of matched fixture facts 1 → 1 (of 3). Per fixture, median input was 4,521 → 2,578 for `api-db-pool`, 4,781 → 4,133 for `checkout-429`, and 1,617 → 1,617 for `search-index`.

The substring score hides a difference in the answers. In all three `api-db-pool` runs the v0 answer blamed the cache service and matched 0/3 facts, while in all three v1 runs it named the database connection pool, idle-in-transaction sessions and `acquire_timeout`, matching 1/3. The `checkout-429` answers from both policies matched 1/3 and the `search-index` answers matched 2/3 in both. These are substring counts, not an accuracy judgement.

An initial trial on `gemini-3.5-flash-lite` was discarded before this matrix: roughly a third of its first-turn responses returned HTTP 200 with no `message.content` (`finish_reason: function_call_filter: MALFORMED_FUNCTION_CALL`), which the client rejects as an invalid completion shape. Those discarded runs are the second model series visible in the AI Agents overview capture.

### What went wrong

I cite two runs for the same fixture and repetition: v0 `v0-api-db-pool-r1-2026-12-19T18-42-56-766Z` ([Sentry trace](https://mg-agent-lab.sentry.io/explore/traces/trace/16801214faf94e459b644a0896bf8554/)) and v1 `v1-api-db-pool-r1-2026-12-19T18-43-24-727Z` ([Sentry trace](https://mg-agent-lab.sentry.io/explore/traces/trace/1f73ec188dad446ab565c794da4b549c/)). Both links open the `mg-agent-lab` Sentry organization and ask for a Sentry login; the captures below show the same two traces. The v0 Conversations replay is where the failure pattern is easiest to see: 7 LLM calls, 4.6K tokens and 9 tool calls with 3 errors.

In this pair, the v0 audit covered 24 spans, 7 model calls and 9 tool calls (3 failed) and reported 4,521 input tokens from 7 of 7 model calls with a calculated cost of $0.001360. It flagged a `retry_storm` (2 consecutive failed `service_health` attempts, 0 ms of wall time, spans `a0b0f5c29994f0cf` and `b9d6a74ddb5c7d05`) and a `failed_tool_loop` (`service_health` failed 3 times with the same error, spans `a0414b70d50b0a11`, `a0b0f5c29994f0cf`, `b9d6a74ddb5c7d05`). The v1 audit covered 13 spans, 4 model calls and 4 tool calls (2 failed) and reported 2,578 input tokens from 4 of 4 model calls with a calculated cost of $0.000825; it flagged only a `failed_tool_loop` (`service_health` failed 2 times, spans `964ec558bffe6b44`, `8f84da85378ddd1d`). Both audits estimated 0 tokens of repeated-input waste: in this pair the v0 extra input came from retries and additional turns, not from re-delivering a successful read result. Neither audit reported `duplicate_tool_call` or `context_bloat`.

Every finding quoted above comes from those two audits. The audit checks four patterns:

- `duplicate_tool_call` links a repeated successful uncached read to the first one with the same tool and arguments. A repeat with no verified delivery adds zero estimated tokens.
- `context_bloat` counts deliveries after the first for a read result whose estimate is **at least 40%** of the next responding chat's positive reported input. It skips repeats already attributed to duplicate calls. Large fixture runbooks are roughly 3.2 to 4.4 KB. In the API fixture the first matching `fetch_runbook(db)` call in a valid batch is rejected. A later successful read is needed.
- `retry_storm` reports consecutive failed retries and elapsed milliseconds. For the first matching v0 execution in the API and checkout 429 fixtures, attempts 1 to 3 fail and attempt 4 succeeds. Only retries 2 and 3 form the storm. With one call per turn, v1 exhausts its first such call after two attempts.
- `failed_tool_loop` reports failures with the same tool and error in a trace and the number of intervening chats. Local rejections can trigger it within one turn. Both this finding and a retry storm add zero estimated tokens. A later chat can still receive a final error summary.

The estimate divides result length in characters by four and rounds up. It counts the exact result in later chat inputs once per responding turn. Measured usage has its own coverage count. Repeated text alone cannot predict savings.

### How I fixed it

The v1 policy adds a read cache, a correction instruction after a malformed argument, parallel batches, a two-attempt retry cap with a 500 ms wait, a stricter failure guard and turn and input budgets. The prompt requests one call per turn in a single JSON object or a final answer. The parser also accepts fenced objects and batches. A validation failure blocks the whole batch before execution. Both policies request correction for ordinary argument errors. Runtime failures can leave other calls executed.

| behaviour | policy comparison | evidence to inspect |
| --- | --- | --- |
| read cache | v0 repeats the read. After a successful read, v1 can return a reference. The original stays in history in both modes. | `wastewatch.cache_hit`, `wastewatch.source_call_id` |
| first matching malformed-argument injection | v0 emits five local spans for the same rejection, attempts 1 to 5. v1 records one rejection and appends a correction instruction. | `wastewatch.repair_instruction=true` and the instruction in chat input if another chat runs |
| valid batches | v0 runs serially. v1 dispatches all calls together, including writes. | compare sibling start and end timestamps to establish overlap |
| tool 429 | v0 allows up to five attempts per call without a configured delay. v1 allows up to two with a configured 500 ms wait. | `wastewatch.attempt`, `error.type` |
| repeated failure | After each batch the guard checks for five failed logical calls in v0 or two in v1 with the same tool, arguments and error. | `wastewatch.failure_count` on the root when the guard stops the run |
| budgets | v1 allows eight turns and stops when cumulative reported input exceeds 60,000 tokens. v0 has protocol stops and timeouts despite having neither budget. | `wastewatch.stop_reason`, `wastewatch.budget_exceeded` on returned budget stops |

The default 300,000 ms benchmark deadline covers agent work in either mode. Setup, SDK flush and file processing are outside it.

## Traces and Screenshots

The five captures below were taken from the `mg-agent-lab` organization, project `wastewatch`, on 2026-12-20 (KST) after the benchmark.

1. **AI Agents overview**: `sentry-agents-overview-2026-12-20-0350.png`. Explore → Agents filtered to `gen_ai.response.model:gemini-3.1-flash-lite`, listing the 18 final conversations (`v0-…` / `v1-…`, user `wastewatch-bench`). The top widgets cover the project's whole 24-hour window, so they also include an earlier discarded trial on `gemini-3.5-flash-lite`: Estimated Cost $0.0394 total, of which $0.0183 is the 18 final runs (sum of their recorded `gen_ai.cost.total_tokens`).
   ![Sentry AI Agents overview filtered to gemini-3.1-flash-lite, listing the 18 final conversations](https://dev-to-uploads.s3.us-east-2.amazonaws.com/uploads/articles/1pyitrhzgb5wy1xdpl50.png)
2. **Models**: `sentry-models-2026-12-20-0351.png`. Explore → Traces for `gen_ai.operation.type:ai_client` and `gen_ai.response.model:gemini-3.1-flash-lite`: 91 matching `chat gemini-3.1-flash-lite` spans with the `sum(gen_ai.cost.total_tokens)` chart.
   ![Sentry Explore traces for chat spans of gemini-3.1-flash-lite: 91 matching spans and the sum of gen_ai.cost.total_tokens](https://dev-to-uploads.s3.us-east-2.amazonaws.com/uploads/articles/fwg810bgqerbby7mz6dn.png)
3. **Tools**: `sentry-tools-2026-12-20-0351.png`. Explore → Traces for `gen_ai.operation.type:tool` and `gen_ai.tool.name:service_health`: 115 matching `execute_tool service_health` spans. Tool spans carry no response-model attribute, so this view includes the earlier trial as well as the final runs.
   ![Sentry Explore traces for execute_tool service_health spans: 115 matching spans](https://dev-to-uploads.s3.us-east-2.amazonaws.com/uploads/articles/if6q4pc9awr4mv0tqawc.png)
4. **v0 Conversations**: `sentry-conversation-v0-2026-12-20-0351.png`. Replay of `v0-api-db-pool-r1-2026-12-19T18-42-56-766Z` (title “Triage Public API 5xx Incident 4821”): 7 LLM calls, 4.6K tokens, 9 tool calls with 3 errors. The transcript shows the system prompt, the incident, the tool-call group with three `service_health` failures, and the final answer.
   ![Sentry Conversations replay of v0-api-db-pool-r1: 7 LLM calls, 4.6K tokens, 9 tool calls with 3 errors](https://dev-to-uploads.s3.us-east-2.amazonaws.com/uploads/articles/ba97qd8zebcads8lqajx.png)
5. **AI span waterfall**: `sentry-ai-span-waterfall-v0-2026-12-20-0351.png`. Trace `16801214faf94e459b644a0896bf8554` for `v0-api-db-pool-r1-2026-12-19T18-42-56-766Z`: 24 spans, root `gen_ai.invoke_agent` `invoke_agent wastewatch` (span `914d588893e8e22b`, 27.70 s), the seven `gen_ai.chat` spans with their `http.client` children, and the `gen_ai.execute_tool` spans. The trace ID and root span ID match the local ledger row for that run (`runs/v0-api-db-pool-r1-2026-12-19T18-42-56-766Z/ledger.jsonl`).
   ![Sentry AI span waterfall for trace 16801214faf94e459b644a0896bf8554: 24 spans, root invoke_agent wastewatch 27.70 s](https://dev-to-uploads.s3.us-east-2.amazonaws.com/uploads/articles/aydehxo5vgf78lsbxpql.png)

## Bonus

- Conversations: the captured v0 replay is titled “Triage Public API 5xx Incident 4821” and shows the system prompt, the incident prompt, a group of 9 tool calls with 3 errors, and the final answer (7 LLM calls, 4.6K tokens).
- Broken tool calls: in the v0 trace, `service_health` failed three times with `error.type=429` before a later attempt succeeded; the Agents overview lists 3 errors for that conversation (2 for its v1 counterpart `v1-api-db-pool-r1-2026-12-19T18-43-24-727Z`). No capture here includes a Tool Errors widget, so I quote no count from it.
- Repeated input: neither audit of the cited pair found repeated-input waste. The `retry_storm` and `failed_tool_loop` findings add zero estimated tokens, and the audit line shows `estimated waste: 0 tokens` against 4,521 measured input tokens (v0, 7 of 7 model calls metered and priced) and 2,578 (v1, 4 of 4). The finding span IDs are listed above.
