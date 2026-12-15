---
title: "The agent audited its own Sentry traces and cut X% of its input tokens"
published: false
tags: devchallenge, sentrychallenge
---

_This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)_

> **DRAFT — not published.** Every `⟦...⟧` marker must be replaced with a measured value from
> `bench/results.json` before publishing. No number goes into this post that the repo cannot
> reproduce with `bun run bench`.

## What I Built

WasteWatch is an on-call triage agent. You give it an incident ("checkout success rate dropped to
62% at 09:41 UTC"), and it works out the failing dependency, the trigger and the next action using
four tools: search logs, read service health, read the runbook, post to the incident timeline.

The part that makes it a submission rather than a demo: **the agent audits its own traces.** After
every run, WasteWatch re-reads the exact span envelope its SDK sent to Sentry and turns the waste it
finds — duplicate tool calls, retry storms, one oversized tool result resent on every turn, a failing
call the model keeps repeating — into the next version's fixes. v0 in this repo is the agent as I
first wrote it. v1 is what the traces told me to change. Same fixtures, same model, same prompt; the
only variable is what the traces taught it.

It runs on Bun with the `@sentry/bun` SDK (11.27.0), instrumented manually, on a small open-weight
endpoint you can point anywhere through `WASTEWATCH_BASE_URL`.

## Demo

- Working demo (no login, no server): ⟦DEMO_LINK — GitHub Pages demo/index.html⟧
- Reproduce locally in two commands: `bun install && bun run bench`

## Code

⟦REPO_LINK — public repository⟧ — MIT.

## How I Traced My Agent with Sentry

The SDK auto-instruments the popular AI libraries, but not on this runtime: on Bun 1.4.5 the OpenAI
client's diagnostics channel is not injectable, so auto-instrumentation produced only an
`http.client` span and the AI Agents dashboard stayed empty. The fix was manual instrumentation to
Sentry's [documented contract](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/)
— which is also what makes the custom attributes possible.

Every run produces the same three span shapes:

- `invoke_agent wastewatch` (`gen_ai.invoke_agent`) wraps the whole run and carries the incident as
  `gen_ai.input.messages` and the final answer as `gen_ai.output.messages`.
- `chat openai-fast` (`gen_ai.chat`) is one span **per model call**, closed before any tool runs, with
  `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.system_instructions`,
  `gen_ai.input.messages`, `gen_ai.tool.definitions`, `gen_ai.output.messages`,
  `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens` and
  `gen_ai.cost.total_tokens`.
- `execute_tool search_logs` (`gen_ai.execute_tool`) is one span per tool execution, carrying
  `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result`, and on failure `error.type` plus a span
  status of 2 — which is what fills the Tool Errors widget.

Conversations get `gen_ai.conversation.id` = the run id, so each incident replays in the Conversions
view with its messages and tool calls attached.

Token usage is never estimated: `gen_ai.usage.*` is the provider's own `usage` object, and cost is
computed from a per-million-token table that is in the repo. When a model has no published price the
cost attribute is omitted instead of guessed.

## What the Traces Showed

**1. How it performs.** Over ⟦REPS⟧ runs per mode on ⟦FIXTURES⟧ incidents, the median run took
⟦V0_WALL⟧ ms in v0 and ⟦V1_WALL⟧ ms in v1, with ⟦V0_IN⟧ → ⟦V1_IN⟧ input tokens and ⟦V0_COST⟧ →
⟦V1_COST⟧ per run. ⟦MATCH_LINE — answer facts matched⟧

**2. What went wrong.** The v0 trace has three signature failures, all visible in the waterfall:

- Turn 3 fires `execute_tool search_logs` three times with identical arguments. In the database
  fixture the same 6 log lines come back each time, and each copy is resent to the model on every
  later turn (finding: `duplicate_tool_call`, ⟦DUP_TOKENS⟧ tokens).
- Two of those spans are red: `error.type=429`. The client retried immediately with no backoff, so
  the fixture's rate-limit fault answered every retry, and the model spent a turn reading failures it
  could have avoided (finding: `retry_storm`, ⟦RETRY_SPANS⟧ spans).
- `fetch_runbook` returns ⟦RUNBOOK_TOKENS⟧ tokens of runbook and it stays in the conversation: every
  later `chat` span pays for it again (finding: `context_bloat`, ⟦BLOAT_SHARE⟧% of the following
  request).
- A malformed tool call is retried five times unchanged instead of being repaired once (finding:
  `failed_tool_loop`, ⟦LOOP_SPANS⟧ failing spans).

**3. How I fixed it.** Four changes, each traceable to a span in the list above:

| fix | what it changes | proof in the trace |
| --- | --- | --- |
| per-run result cache | identical read calls are served locally | `wastewatch.cache_hit=true` |
| one repair instead of five retries | a rejected call gets a correction message | one failing span, not five |
| parallel independent reads | sibling tool spans overlap | wall time per turn |
| turn and token budget | the run cannot grow without bound | `wastewatch.stop_reason`, `wastewatch.budget_exceeded` |

## Traces and Screenshots

⟦SCREENSHOTS — 4 images to attach: (1) AI Agents overview for the project, (2) Models tab with token
and cost per model, (3) Tools tab with the failing `search_logs` calls, (4) a Conversations replay of
one v0 run, (5) the trace waterfall with AI Spans filtered. Each caption must name the run id it
shows.⟧

## Bonus

- **Conversations.** Every run is one conversation; the title comes from the incident text, so a
  reviewer can open the failing run and read the exact tool calls in order.
- **Broken tool calls.** The fixture injects one malformed argument, and v0 turns it into five
  identical red spans while v1 turns it into one. The Tool Errors widget makes that difference
  visible without reading logs.
- **Wasted tokens.** The audit reports ⟦WASTE_TOKENS⟧ estimated wasted tokens (⟦WASTE_SHARE⟧% of
  measured input) for the shown v0 run, and names the span ids. Estimated, not measured: the report
  prints the measured input total beside it so the two can never be confused.
