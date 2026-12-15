# Demo script (3 minutes)

Everything below runs from the repo root with `bun install` already done.

## Before recording

```bash
export SENTRY_DSN='https://<key>@o<org>.ingest.us.sentry.io/<project>'
bun run bench --reps 3      # writes bench/results.json and runs/<runId>/ledger.jsonl
bun run demo                # writes demo/index.html
open demo/index.html        # or drag it into a browser; it needs no server and no network
```

Have two Sentry tabs ready: **Explore → Agents** (Overview / Models / Tools / Conversations) for the
project, and **Explore → Traces** with the `is_transaction:false` filter and the AI Spans toggle on.

## 0:00 - 0:15 · the hook

`demo/index.html`, top of the page, no scrolling:

> "The agent doesn't just send traces to Sentry — it reads them back and stops wasting tokens."
>
> Input tokens / run: **-X%** · Cost / run: **$Y** · Wall time / run: **Z ms** · Failed tool calls: **N → M**

Say the one sentence: *"Same fixtures, same model, same prompt. The only thing that changed is what
the traces taught it."*

## 0:15 - 0:50 · what the agent is

Show Sentry **Conversations** for one v0 run. Read the conversation title and the first tool call
aloud: the model asked for `service_health(api)`, then `search_logs(db, pool)`, then the runbook.
Point at the token numbers on each turn.

## 0:50 - 1:40 · what went wrong (v0)

In Sentry **Traces**, open the same run:

1. Turn 3 has **three** `execute_tool search_logs` spans with identical arguments — the same log
   lines fetched again.
2. Two of them are red: `error.type=429`. The client retried with no backoff, so the provider limit
   answered every retry.
3. The `fetch_runbook` span returns ~4 KB, and every later `chat` span's input tokens stay high: the
   whole runbook is resent on each turn.
4. Tool Errors widget: the failing tool count for v0.

## 1:40 - 2:20 · the audit

Terminal:

```bash
bun run audit --run <v0 runId>
```

Read the four lines that matter: measured input tokens, measured cost, the waste estimate, and the
first finding with its span ids. Say the sentence on screen: *"This is the same envelope Sentry
received — the audit is not a second logging path."*

## 2:20 - 3:00 · what changed (v1)

Switch to the v1 column of the demo page and the v1 trace in Sentry:

- identical `search_logs` call → one span with `wastewatch.cache_hit=true`
- one rejected call instead of five, then a repair turn
- overlapping sibling spans where reads were independent
- `wastewatch.stop_reason=final`, turns and input tokens both lower

Close on the summary table: input tokens, cost, wall time, failed tools.

## If you record video instead of linking the page

Record the screen at 1280x720, no audio needed if you caption each step. Keep the Sentry tab and the
terminal visible in the same shot for the audit step, because that is the claim being made: the audit
reads what Sentry received.
