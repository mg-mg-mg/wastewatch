## 1. Module interfaces

Paths are relative to `src/`. These are declaration sketches for Bun, strict TS 7 and Zod 4. Section 2 defines Action and Final. Section 3 defines Fixture. All run state belongs to one invocation.

```ts
import type * as Sentry from "@sentry/bun"
import { z } from "zod"

type Mode = "v0-naive" | "v1-hardened"
type ModePolicy = {
  mode: Mode
  cache: boolean
  invalidArgs: "repeat" | "repair"
  stopAtSameFailure: 5 | 2
  independentCalls: "serial" | "parallel"
  maxTurns: 8 | null
  maxInputTokens: 60000 | null
  retries429: 5 | 1
  delayMs429: 0 | 500
  exhausted429: "error" | "cache-or-summary"
}
declare const policies: Readonly<Record<Mode, ModePolicy>>

type Message = { role: "system" | "user" | "assistant", content: string }
type Request = { baseUrl: string, model: string, temperature: number, messages: readonly Message[] }
type Usage = { input: number, output: number }
type Reply = { text: string, model: string, finishReason: string, usage: Usage | null }
declare function chatComplete(request: Request, signal: AbortSignal): Promise<Reply>

type Prices = { input: number, output: number }
declare const costTable: Readonly<Partial<Record<string, Prices>>>
declare function costUsd(model: string, usage: Usage): number | null

type Args = {
  search_logs: { service: string, query: string }
  service_health: { service: string }
  fetch_runbook: { service: string }
  post_timeline: { service: string, note: string }
}
type Tool = keyof Args
type Call = { id: string, tool: Tool, args: unknown }
type ValidCall = { [K in Tool]: { id: string, tool: K, args: Args[K] } }[Tool]
type ToolResult = { id: string, text: string, error: string | null }
type ToolSpec<K extends Tool> = {
  input: z.ZodType<Args[K]>
  execute(args: Args[K], state: State): Promise<string>
}
declare const tools: { [K in Tool]: ToolSpec<K> }
type Input = { runId: string, fixture: Fixture, request: Request, signal: AbortSignal }
type State = {
  input: Input, policy: ModePolicy, turn: number, inputTokens: number
  cache: Map<string, Promise<ToolResult>>, failures: Map<string, number>
  remaining429: number, malformedInjected: boolean, timeline: string[]
}
declare function executeTool(call: Call, state: State): Promise<ToolResult>
type Outcome = { answer: Final, stop: "final" | "budget" | "loop" | "protocol" }
declare function runAgent(input: Input, policy: ModePolicy): Promise<Outcome>

type Work<T> = (span: Sentry.Span) => Promise<T>
declare function withAgentSpan(state: State, work: Work<Outcome>): Promise<Outcome>
declare function withChatSpan(state: State, request: Request, work: Work<Reply>): Promise<Reply>
declare function withToolSpan(state: State, call: Call, work: Work<ToolResult>): Promise<ToolResult>

type Factory = NonNullable<NonNullable<Parameters<typeof Sentry.init>[0]>["transport"]>
declare function ledgerTee(runId: string, downstream: Factory | null): Factory
type Item = {
  trace_id: string, span_id: string, parent_span_id?: string, op: string
  start_timestamp: number, timestamp: number, data: Readonly<Record<string, unknown>>
}
declare function readLedger(runId: string): Promise<readonly Item[]>
type Finding = {
  pattern: "duplicate_tool_call" | "retry_storm" | "context_bloat" | "failed_tool_loop"
  span_ids: string[], tokens_wasted_est: number, cost_usd_est: number | null, sentence: string
}
type Detector = (items: readonly Item[]) => Finding[]
declare const duplicateToolCall: Detector, retryStorm: Detector
declare const contextBloat: Detector, failedToolLoop: Detector
declare function report(items: readonly Item[], findings: readonly Finding[]): string

type Run = {
  runId: string, traceId: string, fixtureId: string, mode: Mode, repetition: number
  startedAt: string, model: string, endpoint: string, temperature: number
  usage: Usage | null, usd: number | null, wallMs: number, sumMs: number
  p50Ms: number | null, p95Ms: number | null, turns: number, chats: number
  tools: number, failedTools: number, hits: number, endpointRetries: number
  outcome: Outcome | null, failure: string | null, matched: number, required: number
}
type Results = { runs: Run[], summary: Record<string, number | null> }
declare function bench(fixtures: readonly Fixture[], request: Request): Promise<Results>
declare function buildDemo(results: Results, read: typeof readLedger): Promise<void>
declare function dispatch(argv: readonly string[]): Promise<number>
```

| Module | Contract |
|---|---|
| model/client, telemetry/cost | One fetch per attempt to the configured chat completions route. Map prompt/completion counts to input/output. Validate response before use. Read optional key only at send time. Rates are USD per million tokens by model. Cost = (input × input rate + output × output rate) / 1,000,000. Unknown price yields null. |
| agent/tools, modes, loop | Strict argument objects with nonblank strings and fixture membership checks. Validate unknown input before dispatch in both modes. Narrow by tool name. Check every dynamic lookup and array access. Omit absent optional keys. Timeline writes stay in memory. |
| telemetry/ledger | Tee the outgoing envelope unchanged to the configured transport, preserving send/flush results. Append each span payload verbatim as one JSON line in `runs/<id>/ledger.jsonl`. If packaged as a transaction, retain its root and child spans once, normalizing only on read. With no DSN use a local-only transport and inert initialization DSN. No network egress from that transport. |
| instrument, telemetry/spans | Initialize before work, sample 1.0, set conversation ID to run ID, user ID to `wastewatch-bench`. Route by root run ID/trace, isolate runs and await flush including disk writes. Surface write/flush failures. Reject unsafe path IDs and prevent overwrites. |
| audit/detect, audit/report, audit | Validate ledger rows, join by trace and parent, sort by start and recorded call order. Audit only the selected ledger. Cite span IDs in every finding. |
| bench, demo/build, index | Dispatch `run --fixture <id> --mode <mode>`, `bench`, `audit --run <id>`, `demo`. Invalid arguments return 2, execution failures 1, success 0. Demo reads saved results and ledgers. |

Manual spans use names below, op `gen_ai.<operation>`, and `gen_ai.operation.name` equal to the first word. Every span carries `gen_ai.conversation.id`, `wastewatch.run_id` and `wastewatch.mode`. Child spans carry `wastewatch.turn` and `wastewatch.attempt` (one-based). Close each chat before starting sibling tools.

| Name | Required attributes under `gen_ai.` |
|---|---|
| invoke_agent {agent} | agent.name, input.messages, output.messages on completion |
| chat {model} | provider.name, request.model, system_instructions, input.messages, tool.definitions, response.model, output.messages, response.finish_reasons, usage.input_tokens, usage.output_tokens, cost.total_tokens (USD) |
| execute_tool {tool} | tool.name, tool.call.arguments, tool.call.result, plus `wastewatch.call_id` and `wastewatch.call_index` outside this namespace |

Serialize message arrays as JSON with role and parts containing type and content. Map actions and results to `tool_call` and `tool_call_response` parts with matching IDs. Serialize definitions from registry schemas. Failed attempts set status code 2 and `error.type`. Flag missing response, usage or price fields as incomplete coverage, never synthesize measurements.

## 2. JSON action protocol

One assistant message contains one strict JSON object. No fences, commentary, extra fields or native tool calls.

```ts
type Action = { action: "tools", calls: [ValidCall, ...ValidCall[]] }
type Final = { action: "final", answer: string }
type Diagnostic = "invalid_json" | "unknown_tool" | "invalid_args" | "missing_action"
type Problem = { error: Diagnostic, index: number | null, detail: string }
declare function parseTurn(text: string, fixture: Fixture): Action | Final | Problem
```

| Turn | Exact example |
|---|---|
| Tools | `{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"api"}}]}` |
| Final | `{"action":"final","answer":"The API is degraded because the database pool is exhausted."}` |

Check in order. Reject the whole batch before side effects. Retain the offending raw call for validation telemetry.

| Error | Condition |
|---|---|
| invalid_json | JSON decoding fails, including trailing prose |
| missing_action | Non-object, missing or unsupported action discriminator |
| unknown_tool | A string tool name is absent from the registry |
| invalid_args | Other shape or schema violation, empty calls, duplicate/blank IDs, missing tool, unknown service or blank answer |

Use zero-based call index or null for message errors. Send results in request order as JSON `{"results":[{"id":"c1","text":"degraded","error":null}]}` in a user message. The next model request includes prior history. A final answer ends the run. Partial answers use the same final shape and carry the stop reason separately.

Exact v1 repair text, with the diagnostic and first failing path/schema expectation substituted, sent as a user message on the next turn:

> Your response failed validation ({error} at {path}: {detail}). Return one corrected JSON object using the listed tool schemas or a final answer. Do not include Markdown or commentary.

For invalid tool arguments record `invalid_tool_args` before repair. v0 repeats the rejected call locally through validation five times total. v1 stops on the second matching failure keyed by tool, canonical arguments and error type. For message errors use diagnostic and path, with one repair in v1 and immediate protocol stop in v0. Never execute rejected arguments.

## 3. Fixture schema

Declarative Zod 4 schema for static synthetic JSON. Named refinements below are predicates, with no implementation here.

```ts
declare function validRunbooks(books: Record<string, string>): boolean
declare function linkedServices(value: unknown): boolean

const Text = z.string().trim().min(1)
const Service = z.string().regex(/^[a-z][a-z0-9_-]*$/)
const Target = z.strictObject({
  tool: z.enum(["search_logs", "service_health", "fetch_runbook", "post_timeline"]),
  args: z.record(z.string(), z.json())
})
const FixtureSchema = z.strictObject({
  id: Service,
  prompt: Text,
  services: z.array(Service).min(1),
  logs: z.array(z.strictObject({
    timestamp: z.iso.datetime({ offset: true }), service: Service, line: Text
  })).min(1),
  health: z.record(Service, z.strictObject({
    status: z.enum(["healthy", "degraded", "down"]), detail: Text
  })),
  runbooks: z.record(Service, z.string().min(1)).refine(validRunbooks),
  faults: z.strictObject({
    rateLimit: Target.extend({ calls: z.int().positive() }).nullable(),
    malformed: Target.extend({ replaceArgs: z.json() }).nullable()
  }),
  expected: z.strictObject({ mustInclude: z.array(Text).min(1) })
}).refine(linkedServices)
type Fixture = z.infer<typeof FixtureSchema>
```

| Predicate or trigger | Rule |
|---|---|
| validRunbooks | Exactly one value measures 6,144–8,192 UTF-8 bytes inclusive. Other books are shorter. |
| linkedServices | Unique service IDs, matching health and runbook keys, known log services. Both targets pass their tool schema and membership checks. Replacement must fail that schema. Require distinct normalized facts. Reject duplicate fixture IDs and reserved ID `all` at suite load. |
| malformed | On the first matching raw call replace args before validation once per run. Replay the replacement in v0. A corrected v1 call proceeds normally. |
| rateLimit | First N actual executions matching tool and recursively key-sorted JSON args return 429 before effects. Retries consume N, cache hits and validation errors do not. |
| Isolation | Reset counters per run. Keep faults and expected facts out of prompts and tool responses. Record fired triggers and mark missed coverage explicitly. |

## 4. v0 vs v1 policy matrix

Use the same prompt, schemas, model and fixtures. Each executed attempt, cache lookup that serves a result, or rejected tool call has a tool span. Boolean attributes are explicit even when false.

| Behavior | v0-naive | v1-hardened | Evidence |
|---|---|---|---|
| Result reuse | Execute and resend full result | Memoize successful reads by canonical target per run, share in-flight reads, evict failures. Return a reference to the original result ID on hits | `wastewatch.cache_hit`, `wastewatch.source_call_id`, `gen_ai.tool.call.result` |
| Argument validation | Repeat failed validation, no repair | One rejected span then request correction | `error.type=invalid_tool_args`, next chat `wastewatch.repair=true` |
| Failure guard | Stop at five identical rejections | Stop at two, return partial answer | `wastewatch.failure_count`, root `wastewatch.stop_reason=loop` |
| Scheduling | Sequential | Promise.all for independent reads, serialize timeline writes as barriers | `wastewatch.parallel`, `wastewatch.turn`, sibling time overlap |
| Turn limit | Unbounded | At most eight model turns, including repairs | `wastewatch.turn`, root `wastewatch.budget_exceeded`, `wastewatch.limit=turns` |
| Input limit | Unbounded | 60,000 cumulative input tokens, stop with partial answer | `wastewatch.input_total`, `wastewatch.budget_exceeded`, `wastewatch.limit=input` |
| 429 retry | Five immediate retries after initial attempt | One retry after 500 ms | `error.type=429`, `wastewatch.attempt`, `wastewatch.backoff_ms` |
| Persistent 429 | Return error | Reuse available prior success or give a short unavailable-result summary | `wastewatch.fallback` = error, cache or summary |

Budget check before each request uses prior usage plus estimated next input. After each reply reconcile with actual usage, retaining estimates only when usage is missing. Accept a final answer on the last allowed turn. Otherwise stop before more work when exhausted and summarize collected evidence locally. Transport retries share a turn. The malformed-call guard excludes 429s. Cache hits rebind the result to the new call ID. Only a prior read may supply fallback data, never a fabricated write acknowledgement.

## 5. Audit formulas

Only ledger items contribute evidence. Below, fields refer to span data. T = tool span, C = chat span, I(C) = `gen_ai.usage.input_tokens` or estimated serialized prompt size if absent. E(text) = ceil(Unicode code points / 4) tokens. Decode JSON strings before counting text. Include system instructions and definitions once in prompt estimates.

Let R(T) be the later chat turns that actually include T's result, matched by response ID in `gen_ai.input.messages`. Count each transmission once per turn, excluding transport retries. Use run-unique call IDs for accepted actions. A reference alone carries no repeated payload. Attribute estimated tokens to the receiving model.

| Detector | Inputs besides span IDs and order | Trigger and estimated waste in input tokens |
|---|---|---|
| duplicate_tool_call | T `gen_ai.tool.name`, `gen_ai.tool.call.arguments`, `gen_ai.tool.call.result`, `wastewatch.cache_hit`, call ID | Group successful non-hit executions by canonical target. At least two. Sum E(result) × size of R(T) over all but first. Include first ID for comparison. |
| retry_storm | C `wastewatch.request_id`, `wastewatch.attempt`, request model, input messages, I(C) | At least three consecutive retries of the same logical request with unchanged payload, four attempts minimum. Sum I(C) over retries only. A tool 429 alone never qualifies. |
| context_bloat | T result and call ID, C messages and I(C) | For each full result, test E(result) / I(C) ≥ 0.40 on first inclusion with positive denominator. Count E(result) × number of subsequent inclusions after that first necessary delivery. |
| failed_tool_loop | T `error.type`, timestamps, C timestamps and I(C) | Group failed tools by error type occurring at least twice. Sum I(C) for chats wholly between consecutive failures in that group. Adjacent failures yield zero tokens and still produce a finding. |

Report each pattern, implicated tool and chat IDs, sentence, estimated tokens and estimated USD (sum attributed tokens × model input rate / million). Unknown rates propagate null. Patterns overlap, so never add their totals as net savings.

Show measured input and output sums from `gen_ai.usage.*` alongside chat coverage counts, with missing attempts listed. Label chars/4 substitutions and all counterfactual waste **estimated**, even when based on measured usage. Price-table dollars are estimates. Show measured mode differences separately.

## 6. Bench protocol

| Step | Decision |
|---|---|
| Schedule | Three fixture IDs × five repetitions × both policies = 30 slots. Alternate which mode goes first by repetition. Run sequentially with fresh state and trace per slot. Use the same temperature (default 0) and configured model throughout. Record UTC start and sanitized endpoint origin. |
| Configuration | Honor `WASTEWATCH_BASE_URL`, `WASTEWATCH_MODEL`, optional `WASTEWATCH_API_KEY`, optional `SENTRY_DSN`. Never persist credentials, headers or URL query strings. |
| Endpoint failures | Timeout after 30 s per fetch. Retry network failures, timeouts, HTTP 408, 429 and 5xx up to three times with 1, 2 and 4 s waits. Honor longer Retry-After within the run deadline. Same payload and request ID, separate chat span per attempt. Other HTTP errors or invalid provider envelopes end the slot. Model JSON errors follow section 2. |
| Termination | A shared five-minute external bench deadline per slot bounds runaway v0. Keep exhausted, cancelled and incomplete slots with reasons. Never replace them with fresh samples. Continue the matrix. |
| Record | Persist section 1 Run fields in `bench/results.json`. Usage and USD sum all chats with complete coverage, otherwise null for the affected total. Record requested model and retain response model in spans. Count all chat and tool spans, failed tool spans, cache hits, distinct turns and endpoint retries. |
| Timing | wallMs covers agent start through stop including waits. sumMs, p50Ms and p95Ms describe durations of child spans in milliseconds, excluding the root. Parallel durations can overlap. Use wallMs across runs for headline p95. |
| Correctness | Normalize answer and facts with NFKC, lowercase, collapse whitespace and trim. Count distinct required phrases appearing as literal substrings. Score matched / required. Pass only a completed final with all facts. Partial answers retain score and fail completion. Failed slots score zero. This checks phrase coverage only. |
| Aggregation | Group by fixture × mode and separately by mode over individual runs. Sort valid observations. Interpolate at zero-based rank (n−1)p for median, p95 and quartiles. IQR = Q75 − Q25. Empty groups yield null. Publish sample counts, failures, correctness pass rate and missing values. Include partial outcomes in performance summaries, exclude infrastructure failures. |
| Acceptance | Per fixture compare median input and wall p95 (v1 lower and no higher respectively). Show per-run failed tool counts against v0 ≥3 and v1 ≤1. Flag missed injections, correctness regressions, incomplete groups and reversals. Explain variability even at temperature zero. |
| Output | Persist grouped metrics under keys `scope/mode/metric/stat` using fixture ID or reserved scope `all`. Print the same median and IQR table for console and README. Demo uses pooled medians for input, USD and failed tools, pooled wall p95, identical formatting and no hardcoded claims. |

Build offline `demo/index.html` with inline assets, escaped synthetic text, two waterfalls from the first complete matched pair in fixture/repetition order, one ledger-derived finding and optional Sentry trace links. Label example run IDs separately from pooled metrics. If no pair qualifies, show missing evidence.

## 7. Test matrix

Run `bun test` offline with synthetic envelopes, stub fetch, controlled timers and isolated temporary run directories.

| Test file | Cases and assertions |
|---|---|
| telemetry/spans.test.ts | All section 1 names, ops, attributes, role/parts JSON, matching IDs, user/conversation, sibling ordering, success, code 2 failures and missing usage diagnostics |
| telemetry/ledger.test.ts | Forward original envelope once, local-only capture, root and child extraction, flush and write errors, unsafe IDs and cross-run isolation |
| telemetry/cost.test.ts | 1M input and 0.5M output at rates 2 and 6 give USD 5, zero usage, missing price and no early rounding |
| agent/protocol.test.ts | Both valid variants, each diagnostic, mixed invalid batch without effects, exact repair message, duplicate IDs, extra fields and unknown service |
| fixtures.test.ts | All three fixtures, invalid ISO, missing links, multibyte book boundaries, invalid fault target, deterministic N and malformed replacement, withheld facts |
| agent/cache.test.ts | Reordered keys hit, different args miss, concurrent reads share, failures evict, writes never cached, fresh run misses, v0 resends |
| agent/loop.test.ts | Five v0 failures, one repair then success or stop at two, independent overlap and ordered results, write barrier, six versus two 429 attempts, delays and fallback |
| agent/budget.test.ts | Turn 8 final accepted, no ninth call, projected overrun and measured 60k boundary, partial flags, v0 continues until cancellation |
| audit/duplicate.test.ts | Three identical reads with 8-character results and two then one remaining transmissions give 6 tokens, exclude cache references |
| audit/retry.test.ts | Two retries ignored, three counted without initial prompt, reset on changed request, missing usage labeled |
| audit/bloat.test.ts | 39% excluded, 40% included, count only subsequent full copies, absent result and zero denominator |
| audit/failed.test.ts | Distinct errors ignored, two equal errors with intervening chats, adjacent failures zero, no double-counted intervals |
| audit/report.test.ts | Span IDs, Unicode rounding, measured coverage, estimated USD, unknown rates and overlapping findings |
| bench.test.ts | 30 slots, retryable versus fatal responses, timeouts, no replacement, medians, interpolated p95 and IQR, partial and missing facts |
| demo/build.test.ts | Build from saved `bench/results.json` and matching ledgers. Independently compare all eight displayed values to formatted summary entries. Check offline assets, escaping and example trace IDs. |

Also require clean `tsc --noEmit`, `oxlint --type-aware` and `oxfmt --check`. Capture real Models, Tools and Conversations screenshots separately.

## 8. Gap check

- §5 omits the default URL, model and rates. Pin the tested keyless pair and dated per-million rates before publishing. Document Bun as required for Bun commands.
- §10.4 cannot guarantee a hard 60k input ceiling from post-response usage and chars/4. Require provider token counting or a proven upper bound before dispatch for strict enforcement. Flag overshoot meanwhile.
- §10.7 allows one failed v1 tool span, but persistent 429 alone yields two. Keep raw failures and specify separate acceptance limits per injected fault and attempt count.
- §10.6 defines chat retries while §10.4 injects tool retries. Show tool attempts separately and use a controlled chat-failure test for retry_storm. Never claim a live finding without qualifying spans.
- §10.3 expects fields that failed or unmetered responses cannot supply. Require full response fields on metered successes, record explicit missing-field diagnostics elsewhere and gate headline comparisons on complete coverage.
