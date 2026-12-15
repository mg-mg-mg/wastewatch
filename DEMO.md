# Demo script (3 minutes)

Everything below runs from the repo root with `bun install` already done.

## Before recording

```bash
export SENTRY_DSN='https://<key>@o<org>.ingest.us.sentry.io/<project>'
export WASTEWATCH_BASE_URL='<openai-compatible endpoint>'
export WASTEWATCH_MODEL='<model id>'
export WASTEWATCH_API_KEY='<free-tier key>'
bun run bench --reps 3      # writes bench/results.json and runs/<runId>/ledger.jsonl
bun run demo                # writes demo/index.html
open demo/index.html        # or drag it into a browser; it needs no server and no network
```

Have two Sentry tabs ready: **Explore → Agents** (Overview / Models / Tools / Conversations) for the
project, and **Explore → Traces** with the `is_transaction:false` filter and the AI Spans toggle on.

Play the demo against one real pair. Everything below is a cue, not a guarantee: say what the screen
shows and skip a point the chosen pair does not exhibit.

Before recording, confirm the demo page shows real numbers. `n/a` means the page has no eligible
pair of runs yet: either the bench has no completed, flushed and fully metered pair, or that pair has
no jointly priced cost. Open `bench/results.json` and read the counts before narrating anything.

## 0:00 - 0:15 · the hook

`demo/index.html`, top of the page, no scrolling:

> "The agent doesn't just send traces to Sentry — it reads them back and stops wasting tokens."
>
> Input tokens / run: **v0 → v1** · Cost / run: **v0 → v1** · Wall time / run: **v0 → v1** · Failed tool calls: **N → M**
>
> Read the paired numbers from the page: the input-token change and the cost change are shown only
> for fixture+repetition pairs where both modes are completed, flushed and fully metered; the two
> medians beside them are the per-mode wall times.

Say the one sentence: *"Same fixtures, same model, same prompt. The only thing that changed is what
the traces taught it."*

## 0:15 - 0:50 · what the agent is

Show Sentry **Conversations** for one v0 run. Read the conversation title and the first tool call
aloud: the model asked for `service_health(api)`, then `search_logs(db, pool)`, then the runbook.
Point at the token numbers on each turn.

## 0:50 - 1:40 · what went wrong (v0)

In Sentry **Traces**, open the same run:

1. The same `execute_tool search_logs` call appears more than once with identical arguments — the
   same log lines fetched again, and the result re-sent on later turns.
2. The rate-limited call is tried again immediately: `error.type=429` on consecutive attempts with
   `wastewatch.attempt` 1..4 (the fixture injects three failures, so v0 succeeds on the fourth
   attempt and v1 gives up after two).
3. The `fetch_runbook` span returns 3–4 KB, and every later `chat` span's input tokens stay high: the
   whole runbook is in context for the rest of the run. Whether this becomes a `context_bloat`
   finding depends on the 40% share rule, so read the audit instead of assuming it.
4. Tool Errors widget: the failing tool count for v0.

## 1:40 - 2:20 · the audit

Terminal:

```bash
bun run audit --run <v0 runId>
```

Read the four lines that matter: measured input tokens with its coverage, calculated cost, the waste
estimate, and the first finding with its span ids. Say the sentence on screen: *"The audit reads the
same span items the SDK forwards to Sentry — not a second logging path."*

## 2:20 - 3:00 · what changed (v1)

Switch to the v1 column of the demo page and the v1 trace in Sentry:

- identical `search_logs` call → one span with `wastewatch.cache_hit=true` and a short reference in
  the model's input instead of the payload
- one rejected call plus `wastewatch.repair_instruction=true` instead of five identical rejection spans
- a tool 429 tried twice, 500 ms apart, instead of up to five immediate attempts
- overlapping sibling spans where reads were independent
- `wastewatch.stop_reason=final`, turns and input tokens both lower

Close on the summary table: input tokens, cost, wall time, failed tools.

## If you record video instead of linking the page

Record the screen at 1280x720, no audio needed if you caption each step. Keep the Sentry tab and the
terminal visible in the same shot for the audit step, because that is the claim being made: the audit
reads the span items the SDK forwards to Sentry, and the Sentry tab shows that the same items arrived.
