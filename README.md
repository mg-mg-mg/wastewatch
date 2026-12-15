# WasteWatch

**An on-call triage agent that reads its own Sentry Agent Tracing spans back and stops wasting tokens.**

Most agent demos send traces to Sentry and stop there. WasteWatch closes the loop: every run writes
the exact span envelope its SDK sends, and a post-run audit turns that envelope into findings
(`duplicate_tool_call`, `retry_storm`, `context_bloat`, `failed_tool_loop`) with the span ids and the
tokens each one cost. Those findings become the next version of the agent: v0 → v1 in this repo.

Same fixtures, same model, same prompt. The only thing that changes is what the traces taught it.

```
                ┌──────────────┐        gen_ai spans        ┌──────────────┐
 fixture ──────▶│  agent loop  │───────────────────────────▶│    Sentry    │
   (logs,       │  v0 / v1     │  invoke_agent / chat /     │  AI Agents   │
    runbooks,   └──────┬───────┘  execute_tool + tokens     │ Conversations│
    faults)            │                                    └──────────────┘
                       ▼
                ┌──────────────┐   same envelope, teed        ┌──────────────┐
                │ ledger tee   │────────────────────────────▶ │ audit → fixes│
                └──────────────┘                             └──────────────┘
```

## Quickstart

```bash
bun install

# 1. Send real traces to your own Sentry project (free Developer plan includes Agent Tracing).
export SENTRY_DSN='https://<key>@o<org>.ingest.us.sentry.io/<project>'

# 2. Run one incident, two ways.
bun run run --fixture api-db-pool --mode v1-hardened
bun run run --fixture api-db-pool --mode v0-naive

# 3. Audit a run's own spans.
bun run audit --run <runId printed above>

# 4. A full benchmark, then the static demo page.
bun run bench --reps 3
bun run demo        # writes demo/index.html, no server needed
```

No Sentry DSN? Everything still runs: spans are produced and captured in `runs/<runId>/ledger.jsonl`
through an inert DSN, and the audit reads that ledger. Nothing leaves the machine.

## What the agent does

`WasteWatch` triages a production incident. It has four tools and no network access of its own:

| tool | what it returns |
| --- | --- |
| `search_logs(service, query)` | matching log lines from the fixture, timestamped |
| `service_health(service)` | current status plus a one-line observation |
| `fetch_runbook(service)` | the full runbook (one is deliberately 3-4 KB) |
| `post_timeline(service, note)` | records an incident note |

Each turn the model returns exactly one JSON object:

```json
{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"api"}}]}
{"action":"final","answer":"pool exhausted because a cache client kept idle transactions open"}
```

The batch is validated against the tool schemas before anything runs, so one bad call never leaves
half a turn executed.

## The traces

Spans follow Sentry's [manual instrumentation contract](https://docs.sentry.io/platforms/javascript/guides/node/agent-tracing/manual-instrumentation/),
verified against the AI Agents dashboard:

| span | op | key attributes |
| --- | --- | --- |
| `invoke_agent wastewatch` | `gen_ai.invoke_agent` | `gen_ai.agent.name`, `gen_ai.input.messages`, `gen_ai.output.messages` |
| `chat <model>` | `gen_ai.chat` | `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.tool.definitions`, `gen_ai.output.messages`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.cost.total_tokens` |
| `execute_tool <tool>` | `gen_ai.execute_tool` | `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, `error.type` on failure |

Every span also carries `gen_ai.conversation.id` (Sentry Conversations), `wastewatch.run_id`,
`wastewatch.mode`, `wastewatch.turn` and `wastewatch.attempt`. v1 adds `wastewatch.cache_hit`,
`wastewatch.source_call_id`, `wastewatch.budget_exceeded` and `wastewatch.stop_reason`.

Token usage and cost are the provider's own numbers, not estimates: `gen_ai.usage.*` comes from the
chat completion response and `gen_ai.cost.total_tokens` is computed from a per-million-token table in
[`src/telemetry/cost.ts`](src/telemetry/cost.ts). When a model has no known price and
`WASTEWATCH_ASSUME_PRICE` is unset, the cost attribute is omitted rather than invented.

## What changed between v0 and v1

| behaviour | v0 naive | v1 hardened | the span that proves it |
| --- | --- | --- | --- |
| identical tool call | executed again, result resent | served from the run cache | `wastewatch.cache_hit=true` |
| rejected arguments | same call retried 5× | one rejection, then a repair message | `error.type=invalid_tool_args` count |
| repeated failure | 5 attempts before giving up | stops at 2 with a partial answer | `wastewatch.failure_count`, `wastewatch.stop_reason=loop` |
| independent calls | serial | `Promise.all` | overlapping sibling spans |
| provider 429 | 5 immediate retries | 1 retry with backoff | `wastewatch.attempt` |
| run length | unbounded | 8 turns / 60k input tokens | `wastewatch.budget_exceeded` |

## The audit

`bun run audit --run <runId>` reads `runs/<runId>/ledger.jsonl` — the bytes the SDK sent to Sentry —
and prints:

```
WasteWatch audit
spans: 21 · model calls: 5 · tool calls: 6 (failed 4, cache hits 0)
measured: input 12,431 tokens · output 812 tokens · cost $0.030382
estimated waste: 4,180 tokens (34% of measured input) · $0.009390

1. [failed_tool_loop] 1,842 tokens est.
   search_logs failed 5 times with the same error over 0s, and 2 model call(s) ran between the first and last failure.
   spans: 6f2a..., 91bc...
```

- **Measured** = `gen_ai.usage.*` and `gen_ai.cost.total_tokens` from the spans.
- **Estimated** = characters ÷ 4 for how much of a tool result was resent. The report never mixes the
  two: waste is always labelled an estimate, and the measured input total sits beside it as the
  cross-check.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `SENTRY_DSN` | empty | your Sentry project. Empty = ledger-only, nothing leaves the machine |
| `WASTEWATCH_BASE_URL` | `https://text.pollinations.ai/openai` | any OpenAI-compatible chat endpoint |
| `WASTEWATCH_MODEL` | `openai-fast` | model id sent to that endpoint |
| `WASTEWATCH_API_KEY` | empty | bearer token when the endpoint needs one |
| `WASTEWATCH_TEMPERATURE` | `0.2` | sampling temperature |
| `WASTEWATCH_ASSUME_PRICE` | unset | prices unknown models at $2/$6 per million so cost can still be compared; every such number is labelled an estimate |
| `WASTEWATCH_MIN_INTERVAL_MS` | `0` | minimum spacing between model calls, for endpoints that rate-limit anonymous callers |

The default endpoint needs no key, which is why it is the default: `bun run bench` works on a fresh
machine with no signup. Point `WASTEWATCH_BASE_URL` at any provider for a stronger model.

## Results

<!-- RESULTS:START -->
_Filled by `bun run bench`; the numbers and the run file are in [`bench/results.json`](bench/results.json)._
<!-- RESULTS:END -->

## Project layout

```
src/
  agent/      loop.ts (turn loop, JSON protocol), modes.ts (v0/v1 policies), tools.ts
  audit/      detect.ts (four detectors), report.ts (human output)
  telemetry/  instrument.ts, spans.ts (gen_ai contract), ledger.ts (transport tee), cost.ts
  model/      client.ts (OpenAI-compatible client, pacing, retries)
  fixtures/   three incident fixtures with injected faults and ground truth
  bench.ts, index.ts, demo/build.ts
```

## Honest notes

- **Bun needs manual instrumentation.** On Bun 1.4.5 the Sentry SDK cannot see the OpenAI client's
  diagnostics channel, so `openai` SDK auto-instrumentation yields only `http.client` spans. This
  repo instruments manually, which is also what makes the custom `wastewatch.*` attributes possible.
- **The keyless default endpoint is small.** Its anonymous tier paces callers and rejects large
  requests, which is fine for a 2-3 model call triage and not fine for long documents. That is a
  property of the endpoint, not of the agent.
- **Fixtures are synthetic.** Log lines, health payloads and runbooks are written for this repo; no
  production data is included.

## License

MIT.
