---
title: "WasteWatch: an agent that audits its own Sentry traces"
published: false
tags: devchallenge, sentrychallenge
---

_This is a submission for the [Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02)_

> **DRAFT — not published.** `⟦...⟧` marks a value that comes from a real benchmark run and is still
> empty. Fill it from `bench/results.json` (and the run ids it lists) after
> `bun run bench --reps ⟦REPS⟧` against a keyed endpoint. Nothing else in this post is a
> placeholder, and no number here is invented: every claim without a `⟦...⟧` is reproducible with
> `bun test`, `bun run run …` or `bun run audit …`.

## What I Built

WasteWatch is an on-call triage agent. You give it an incident ("checkout success rate dropped to 62%
at 09:41 UTC"), and it works out the failing dependency, the trigger and the next action using four
tools: search logs, read service health, read the runbook, post to the incident timeline.

The part that makes it a submission rather than a demo: **the agent audits its own traces.** After a
run, WasteWatch re-reads the ledger of span items its instrumentation produced and turns the waste it
finds — duplicate tool calls, retry storms, one oversized tool result resent on every turn, a call
that keeps failing — into findings with the span ids that prove them. Those findings are what drove
v0 → v1 in this repo. v0 is the agent as I first wrote it; v1 is the same agent after the audit.
Same fixtures, the same requested model and the same starting prompt; the policy is chosen per run,
so the returned model and the later history can differ.

It runs on Bun 1.4.5 with `@sentry/bun` 11.27.0, instrumented manually, against any
OpenAI-compatible chat endpoint.

## Demo

- Demo page (static HTML, no login, no server): ⟦DEMO_LINK⟧
- Reproduce locally: `bun install && bun run bench && bun run demo` (the benchmark needs
  `WASTEWATCH_BASE_URL` / `WASTEWATCH_API_KEY` pointing at an endpoint that accepts a 1.5 KB system
  prompt and a 4.4 KB tool result)

## Code

⟦REPO_LINK⟧ — MIT.

## How I Traced My Agent with Sentry

Manual instrumentation was forced, and that turned out to be the useful part.

The Sentry SDK auto-instruments the popular AI libraries, but not on this runtime: on Bun 1.4.5 the
diagnostics channel the OpenAI client would inject through is not available, so auto-instrumentation
produced only an `http.client` span and the AI Agents dashboard stayed empty. So I instrumented to
Sentry's [documented manual contract](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/)
and confirmed the spans land in my project (`mg-agent-lab` / `wastewatch`) — including the
Conversations replay, where the spike conversation opens with its input and output messages.

Every run produces an `invoke_agent` span and at least one chat span; a run that calls a tool also
produces `execute_tool` spans:

- `invoke_agent wastewatch` (`gen_ai.invoke_agent`) wraps the run and carries the incident as
  `gen_ai.input.messages` and the final answer as `gen_ai.output.messages`.
- `chat <model>` (`gen_ai.chat`) is one span **per HTTP attempt**, with `gen_ai.request.model`,
  `gen_ai.response.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`,
  `gen_ai.input.messages`, `gen_ai.tool.definitions`, `gen_ai.output.messages`,
  `gen_ai.response.finish_reasons`, and `gen_ai.usage.input_tokens` / `gen_ai.usage.output_tokens`
  when the endpoint reports them. A provider retry is its own span with `wastewatch.attempt=2`, so the
  waterfall never hides two HTTP calls inside one span.
- `execute_tool <tool>` (`gen_ai.execute_tool`) is one span per tool execution with
  `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result`, plus `error.type` and span status 2 on
  failure — that is what fills the Tool Errors widget.

Every span carries `gen_ai.conversation.id` = the run id, so one incident replays as one conversation
with its messages and tool calls attached, and `wastewatch.run_id` / `wastewatch.mode` so a v0 run and
a v1 run of the same fixture can be compared side by side.
Token usage is never estimated: `gen_ai.usage.*` is the provider's own `usage` object. Cost is
calculated from a per-million-token table in the repo, so I label it calculated; when a price has to
be assumed, the number is labelled an assumption instead of being passed off as measured.

## What the Traces Showed

**1. How it performs.** ⟦PERF — medians over ⟦REPS⟧ reps × 3 fixtures, from `bench/results.json`:
wall time, input tokens, calculated cost, matched answer facts, v0 vs v1.⟧

**2. What went wrong in v0.** These are the four waste shapes the audit is built to find, and the
ones the shipped fixtures exercise. Which of them a given run shows depends on the model's choices,
so the post quotes the findings of the two run ids it links.

- The same `execute_tool search_logs` call with identical arguments more than once in a run; the
  result is sent to the model again on a later turn (finding: `duplicate_tool_call`, with both span
  ids and only the verified re-sends charged).
- `execute_tool fetch_runbook` returns a 3–4 KB runbook that stays in the conversation, so every
  later `chat` span carries it again (finding: `context_bloat`, reported when the result is at least
  40% of the following request and is re-sent after its first delivery).
- The fixture answers a tool call with 429. v0 allows up to five immediate attempts with no delay;
  the shipped fault injects three failures on that call, so v0 answers on the fourth attempt while
  v1 gives up after two (finding: `retry_storm` — reported as attempts and wall time, not tokens,
  because a failed attempt inside one batch never reaches the model).
- An injected malformed argument makes the call fail validation. v0 repeats the same rejected call
  as five identical rejection spans in one turn with no correction; v1 emits one rejection and adds a
  correction instruction to the next request (finding: `failed_tool_loop`).

Which of these appear in a real run depends on the model's own choices, so the post will quote the
findings from the two run ids it links, not from this list.
**3. How the audit shaped v1.** Each change below is traceable to a span:

| fix | what it changes | proof in the trace |
| --- | --- | --- |
| per-run result cache | an identical read is served locally and the model gets a short reference, not the payload again | `wastewatch.cache_hit=true`, `wastewatch.source_call_id` |
| one repair instead of repeated rejections | a rejected call gets one explicit correction instruction | one rejection span, `wastewatch.repair_instruction=true`, and the next request carrying the instruction |
| parallel independent reads | sibling tool spans overlap | wall time per turn |
| 2 attempts, 500 ms apart, on a tool 429 | the rate-limit answer is not hammered | `wastewatch.attempt` = 1, 2 |
| turn and input budget | the run cannot grow without bound | `wastewatch.stop_reason`, `wastewatch.budget_exceeded` |

The detectors were also rewritten so they cannot manufacture savings: a tool result is charged only
when a later `chat` span's input actually contains it, each token is attributed to one finding, and
the report prints `input N tokens from M of K model calls` so a partial usage sample cannot pass as a
total.

## Traces and Screenshots

⟦SCREENSHOTS — attach, each captioned with its run id: (1) AI Agents overview for `wastewatch`,
(2) Models tab with tokens and calculated cost, (3) Tools tab showing the failing `search_logs` calls,
(4) a Conversations replay of one v0 run, (5) the trace waterfall filtered to AI spans.⟧

## Bonus

- **Conversations.** One run is one conversation; the title comes from the incident text, so a
  reviewer can open the failing run and read the tool calls in order.
- **Broken tool calls.** The fixture injects one malformed argument. v0 produces five identical
  rejection spans in one turn, v1 a single rejection plus a correction instruction; the Tool Errors
  widget shows the difference without reading logs.
- **Wasted tokens.** The audit prints the estimated wasted tokens beside the measured input, names
  the span ids, and separates measured tokens, calculated cost and the estimate so the three can
  never be read as each other.
