---
title: "WasteWatch: an agent that audits its own Sentry traces"
published: false
tags: devchallenge, sentrychallenge
---

_This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)_

> **Unpublished draft.** Fill `⟦REPS⟧`, `⟦PERF⟧` and the paired run IDs from a reviewed hosted
> benchmark in `bench/results.json`. Check findings against the corresponding local ledgers.
> Supply the demo, repository and remote trace links separately, along with fresh Sentry captures.
> The external observations below come from earlier experiments.

## What I Built

WasteWatch attempts on-call triage for synthetic incidents. In the checkout fixture, success drops
to 62% at 09:41 UTC. The model can search logs, check service health, read a runbook and post a
timeline note. All four tools operate locally. The benchmark checks the answer for normalized
substrings from the fixture, so even a completed run needs human review for accuracy.

After the run, **WasteWatch estimates repeated input from local spans**. The SDK transport writes
one reserialized envelope per ledger row. An envelope can contain many spans. The audit normalizes
them, deduplicates by trace and span ID and links findings to the relevant spans.

The benchmark compares two fixed policies on the same fixtures, requested model and starting
prompt. Each run starts with v0 or v1 already selected. Later conversation history and the model
returned by the endpoint can differ.

## Demo

- Static demo page — ⟦DEMO_LINK⟧
- Source code under the MIT license — ⟦REPO_LINK⟧

To reproduce locally, use Bun 1.4.5 with the pinned `@sentry/bun` 11.27.0. Set
`WASTEWATCH_BASE_URL`, `WASTEWATCH_MODEL`, `WASTEWATCH_API_KEY` if required, and `SENTRY_DSN`
for remote traces. The client appends `/chat/completions` and expects a non-streaming JSON
response with a nonblank `model` and a `choices` array whose first entry has string
`message.content` and nonblank `finish_reason`. The optional `usage` must be null or an object
with nonnegative integer `prompt_tokens` and `completion_tokens`.

Allow for a roughly 1.5 KB system prompt plus the incident and growing history. The default
endpoint limited anonymous requests in an earlier external trial. Developer plan access to
Agent Tracing was also an external observation. Check current limits and plan access.
Back up existing results before running `bun install`,
`bun run bench --reps ⟦REPS⟧` and `bun run demo`. The benchmark replaces the results file.
For incremental runs, `cell` checks the requested model, endpoint, temperature and assumed rate
before merging. Older files missing the assumption retain usage but cannot be merged and have
no cost medians.

## How I Traced My Agent with Sentry

In a prior external experiment on Bun 1.4.5, OpenAI client auto-instrumentation showed only an
`http.client` span. The SDK warning about missing diagnostics-channel injection establishes only
that injection was missing. I used [manual instrumentation](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/)
here. A separate external spike showed spans and conversation replay. To verify receipt for a
benchmark run, match its local trace and span IDs in Sentry. Even a local-only run can flush
successfully.

The three manual AI span types share `gen_ai.operation.name`, `gen_ai.conversation.id` (the run ID),
`wastewatch.run_id` and `wastewatch.mode`. Chat and tool spans include `wastewatch.turn` and
`wastewatch.attempt`.

- `invoke_agent wastewatch` (`gen_ai.invoke_agent`) wraps the loop and records the incident in
  `gen_ai.input.messages`. Only a returned outcome adds `gen_ai.output.messages`, `wastewatch.turns`
  and `wastewatch.stop_reason`. That output may be a partial answer.
- `chat <model>` (`gen_ai.chat`) covers one model attempt, including pacing, which can abort
  before fetch. Attempt 1 and any retries (2 and possibly 3) have separate spans on the same turn.
  Each starts with `gen_ai.request.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`,
  `gen_ai.input.messages` and `gen_ai.tool.definitions`. A reply adds `gen_ai.response.model`,
  `gen_ai.output.messages` and `gen_ai.response.finish_reasons`. Only reported counts populate
  `gen_ai.usage.input_tokens` and `gen_ai.usage.output_tokens`.
- `execute_tool <tool>` (`gen_ai.execute_tool`) records `gen_ai.tool.name` and `gen_ai.tool.call.arguments`
  for execution attempts, cache hits and local rejections. A returned result adds
  `gen_ai.tool.call.result`. Thrown chat and tool attempts get error status and `error.type`
  without a result.

A chat with usage and a price gets `gen_ai.cost.total_tokens` in USD. The returned model's table
price takes precedence. For an unknown model, `WASTEWATCH_ASSUME_PRICE` sets USD per million input
tokens and output costs three times that rate. Only fallback-priced chat spans get
`gen_ai.cost.assumed=true`. Plain `run` JSON sums available costs without that flag and returns
`costUsd: null` if none were priced. The audit's calculated line includes recorded costs only
for models in the table. The CLI converts repeated input to dollars only when returned models
resolve to one common input rate at audit time. Without returned models it can use the configured
fallback.

## What the Traces Showed

**1. How it performs.** ⟦PERF⟧

Report scheduled and recorded runs for three fixtures × two policies × ⟦REPS⟧ repetitions,
completion, flush, usage and price coverage, and the eligible pair count. Pair the same fixture
and repetition when both runs reached a final answer, flushed successfully and reported usage on
every recorded chat, with at least one chat each. The four demo cards use all eligible pairs
for the percentage change in median input, dollar change in median cost, wall-time medians and
failed tool span totals. Include matched-fact medians and review the answers. The first pair
supplies the example traces and audits.

With no pairs, comparisons show `n/a`. A change from zero median input to nonzero also gives
`n/a` for the percentage. Paired cost needs full pricing in every pair and an explicit null price
assumption. Any configured assumption suppresses it, including zero.

**2. What the audit looks for.** The post will cite two run IDs for the same fixture and repetition,
v0 `⟦V0_RUN_ID⟧` (⟦V0_TRACE_LINK⟧) and v1 `⟦V1_RUN_ID⟧` (⟦V1_TRACE_LINK⟧). Quote only findings
observed in those audits. These are the four patterns to check.

- `duplicate_tool_call` links a repeated successful uncached read to the first one with the same
  tool and arguments. A repeat with no verified delivery adds zero estimated tokens.
- `context_bloat` counts deliveries after the first for a read result whose estimate is
  **at least 40%** of the next responding chat's positive reported input. It skips repeats already
  attributed to duplicate calls. Large fixture runbooks are roughly 3.2–4.4 KB. In the API fixture the first
  matching `fetch_runbook(db)` call in a valid batch is rejected. A later successful read is needed.
- `retry_storm` reports consecutive failed retries and elapsed milliseconds. For the first matching
  v0 execution in the API and checkout 429 fixtures, attempts 1–3 fail and attempt 4 succeeds.
  Only retries 2–3 form the storm. With one call per turn, v1 exhausts its first such call
  after two attempts.
- `failed_tool_loop` reports failures with the same tool and error in a trace and the number of
  intervening chats. Local rejections can trigger it within one turn. Both this finding and a
  retry storm add zero estimated tokens. A later chat can still receive a final error summary.

The estimate divides result length in characters by four and rounds up. It counts the exact result
in later chat inputs once per responding turn. Measured usage has its own coverage count. Repeated
text alone cannot predict savings.

**3. What changes in v1.** The prompt requests one call per turn in a single JSON object or a
final answer. The parser also accepts fenced objects and batches. A validation failure blocks the
whole batch before execution. Both policies request correction for ordinary argument errors.
Runtime failures can leave other calls executed.

| behaviour | policy comparison | evidence to inspect |
| --- | --- | --- |
| read cache | v0 repeats the read. After a successful read, v1 can return a reference. The original stays in history in both modes. | `wastewatch.cache_hit`, `wastewatch.source_call_id` |
| first matching malformed-argument injection | v0 emits five local spans for the same rejection, attempts 1–5. v1 records one rejection and appends a correction instruction. | `wastewatch.repair_instruction=true` and the instruction in chat input if another chat runs |
| valid batches | v0 runs serially. v1 dispatches all calls together, including writes. | compare sibling start and end timestamps to establish overlap |
| tool 429 | v0 allows up to five attempts per call without a configured delay. v1 allows up to two with a configured 500 ms wait. | `wastewatch.attempt`, `error.type` |
| repeated failure | After each batch the guard checks for five failed logical calls in v0 or two in v1 with the same tool, arguments and error. | `wastewatch.failure_count` on the root when the guard stops the run |
| budgets | v1 allows eight turns and stops when cumulative reported input exceeds 60,000 tokens. v0 has protocol stops and timeouts despite having neither budget. | `wastewatch.stop_reason`, `wastewatch.budget_exceeded` on returned budget stops |

The default 300,000 ms benchmark deadline covers agent work in either mode. Setup, SDK flush and
file processing are outside it.

## Traces and Screenshots

⟦SCREENSHOTS⟧ — Capture the AI Agents overview, Models, Tools, v0 Conversations and the AI span
waterfall where available. Caption each with the relevant run IDs and show matching remote IDs.
Describe costs and tool errors only where the captures support them.

## Bonus

- **Conversations.** Check the captured title and replay before describing either. A fenced tool
  call can execute while appearing as text in the serialized messages.
- **Broken tool calls.** Compare the rejection attempts in the traces. Mention the Tool Errors
  widget only if the captures show how it presents those failures.
- **Repeated input.** Show the span IDs behind an observed finding alongside measured usage,
  calculated cost coverage and the separate estimate.
