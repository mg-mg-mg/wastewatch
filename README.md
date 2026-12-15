# WasteWatch

**An on-call triage agent that reads its own Sentry Agent Tracing spans back and stops wasting tokens.**

Most agent demos send traces to Sentry and stop there. WasteWatch closes the loop: every run keeps a
ledger of the span items its instrumentation produced, and a post-run audit turns that ledger into
findings (`duplicate_tool_call`, `retry_storm`, `context_bloat`, `failed_tool_loop`) with the span ids
and the tokens each one wasted. Those findings are what drove v0 → v1 in this repo.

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
and the audit reads that ledger. No trace data leaves the machine without a DSN; the model calls still
go to the endpoint you configured.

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
| `chat <model>` | `gen_ai.chat` (one span per HTTP attempt) | `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.provider.name`, `gen_ai.system_instructions`, `gen_ai.input.messages`, `gen_ai.tool.definitions`, `gen_ai.output.messages`, `gen_ai.response.finish_reasons`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.cost.total_tokens` |
| `execute_tool <tool>` | `gen_ai.execute_tool` | `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, `error.type` on failure |

Every span carries `gen_ai.conversation.id` (Sentry Conversations), `wastewatch.run_id` and
`wastewatch.mode`; the agent span also carries `wastewatch.stop_reason` and `wastewatch.turns`. Chat
and tool spans carry `wastewatch.turn` and `wastewatch.attempt`, so a provider retry is a separate
chat span instead of hiding inside one. v1 adds `wastewatch.cache_hit`, `wastewatch.source_call_id`,
`wastewatch.repair_instruction` and `wastewatch.budget_exceeded`.

Token usage is the provider's own `usage` object, never an estimate: `gen_ai.usage.input_tokens` and
`gen_ai.usage.output_tokens`. Cost is **calculated** from a per-million-token price table in
[`src/telemetry/cost.ts`](src/telemetry/cost.ts), so it is labelled as calculated, and when a price
is assumed through `WASTEWATCH_ASSUME_PRICE` the audit still calls the waste column an estimate.

## What changed between v0 and v1

| behaviour | v0 naive | v1 hardened | the span that proves it |
| --- | --- | --- | --- |
| identical read call | executed again, result resent | served from the run cache; the model gets a short reference | `wastewatch.cache_hit=true` |
| rejected arguments | the same rejected call repeated as five rejection spans, no correction | one rejection, then a correction instruction | `error.type=invalid_tool_args` count, `wastewatch.repair_instruction` |
| repeated failure | 5 attempts before giving up | stops at 2 with a partial answer | `wastewatch.failure_count`, `wastewatch.stop_reason=loop` |
| independent calls | serial | `Promise.all` | overlapping sibling spans |
| provider 429 on a tool | 5 immediate attempts | 2 attempts, 500 ms apart | `wastewatch.attempt` |
| run length | no turn cap, failure guard only | 8 turns, stops once reported input passes 60k | `wastewatch.budget_exceeded` |

## The audit

`bun run audit --run <runId>` reads `runs/<runId>/ledger.jsonl` — the span items the instrumentation
handed to the SDK — and prints this shape (the field labels and the coverage wording are literal;
the numbers come from your run):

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
   spans: <span id>, <span id>, <span id>
```

- **Measured** = `gen_ai.usage.*` from the spans, counted only from calls that reported it.
- **Calculated** = money from the published per-million price table for the model the endpoint named,
  counted only for calls the table can price. It is never printed on the measured line.
- **Estimated** = characters ÷ 4, and only for a tool result the trace shows was actually re-sent in
  a later model call that produced a response, charged once per turn. Each token is attributed to at
  most one finding; `retry_storm` prints attempts and elapsed time, `failed_tool_loop` prints failures
  and the model calls between them, and neither adds a token estimate. The report prints
  `input N tokens from M of K model calls` so a partial usage sample cannot pass as a total, and it
  prints the waste share only when every call reported usage.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `SENTRY_DSN` | empty | your Sentry project. Empty = ledger-only local capture |
| `WASTEWATCH_BASE_URL` | `https://text.pollinations.ai/openai` | any OpenAI-compatible chat endpoint |
| `WASTEWATCH_MODEL` | `openai-fast` | model id sent to that endpoint |
| `WASTEWATCH_API_KEY` | empty | bearer token when the endpoint needs one |
| `WASTEWATCH_TEMPERATURE` | `0.2` | sampling temperature |
| `WASTEWATCH_ASSUME_PRICE` | unset | USD per million **input** tokens for a model with no published price; output is priced at 3× that. The span is marked `gen_ai.cost.assumed=true` and the audit uses the same input rate for its waste dollar figure |
| `WASTEWATCH_MIN_INTERVAL_MS` | `0` | minimum spacing between model calls, for endpoints that rate-limit anonymous callers |
| `WASTEWATCH_RUN_TIMEOUT_MS` | `300000` | wall-clock deadline for one benchmark cell, so an uncapped v0 run cannot stall the matrix |

The default endpoint needs no key, which is why it is the default. That only holds for a short
prompt: its anonymous tier rejects a request as large as this agent's system prompt and runbook, so
for a real benchmark point `WASTEWATCH_BASE_URL` at a provider with a key.

`bun run bench` writes `bench/results.json`, and `bun run cell` merges one run into it. A merge is
refused when the file already holds a different model, endpoint or temperature, so a resumed
benchmark cannot mix two configurations.

## Results

<!-- RESULTS:START -->
_No benchmark is committed: `bench/results.json` is written by `bun run bench` on your machine and is
gitignored here, because the numbers belong to the endpoint and model you run. A run needs an
endpoint that accepts the agent's system prompt (about 1.5 KB of catalogue plus the incident) and its
largest tool result (up to about 4.4 KB). The keyless anonymous tier of the default endpoint rejects requests that large, so point
`WASTEWATCH_BASE_URL`/`WASTEWATCH_API_KEY` at a free-tier key before quoting any number._
<!-- RESULTS:END -->

## Project layout

```
src/
  agent/      loop.ts (turn loop, JSON protocol), modes.ts (v0/v1 policies), tools.ts
  audit/      detect.ts (four detectors), report.ts (human output)
  telemetry/  instrument.ts, spans.ts (gen_ai contract), ledger.ts (transport tee), cost.ts
  model/      client.ts (OpenAI-compatible client, one HTTP attempt, pacing)
  fixtures/   three incident fixtures with injected faults and ground truth
  bench.ts, index.ts, demo/build.ts
```

## Honest notes

- **What is verified in this repo.** The test suite (`bun test`), `tsc --noEmit`, `oxlint --type-aware`
  and `oxfmt --check` pass; span attributes match the contract table above. A manual-instrumentation
  spike in my own Sentry project (`mg-agent-lab` / `wastewatch`) showed its spans and the Conversations
  replay in the AI Agents dashboard; that capture is external to this repo and is one of the
  submission's screenshots, not something a reader can reproduce from the code alone.
- **What is not verified yet.** No benchmark against a hosted model is committed, so this repo makes
  no savings or latency claim. Capture the Sentry screenshots and the demo page only after a keyed
  run, and label every number with the run id it came from.
- **Bun needs manual instrumentation.** On Bun 1.4.5 the Sentry SDK cannot see the OpenAI client's
  diagnostics channel, so `openai` SDK auto-instrumentation yields only `http.client` spans. This
  repo instruments manually, which is also what makes the custom `wastewatch.*` attributes possible.
- **Loops are counted, not charged.** `retry_storm` reports the attempts and their elapsed time;
  `failed_tool_loop` reports the failures and the model calls between them. Neither adds a token
  estimate, because a failed attempt inside one batch never reaches the model.
- **The keyless default endpoint is small.** Its anonymous tier paces callers and rejects a request
  as large as a full triage turn, which is a property of the endpoint, not of the agent.
- **The ledger is not a receipt.** It records the span items the instrumentation produced, one per
  row, in the envelope shape the SDK serialises before transport. Whether Sentry accepted them is
  answered by the dashboard (or `Sentry.flush` plus a sent Sentry view), not by the ledger.
- **Fixtures are synthetic.** Log lines, health payloads and runbooks are written for this repo; no
  production data is included.

## License

MIT.
