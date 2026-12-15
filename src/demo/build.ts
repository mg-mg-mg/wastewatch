import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { audit } from "../audit/report.ts";
import { ResultsSchema, type ModeSummary, type RunRecord } from "../bench.ts";
import { readLedger, type Item } from "../telemetry/ledger.ts";

function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
}

function usd(value: number | null): string {
  if (value === null) return "n/a";
  return `$${value.toFixed(value < 0.01 ? 5 : 3)}`;
}

function num(value: number | null): string {
  if (value === null) return "n/a";
  return value.toLocaleString("en-US");
}

function ms(value: number | null): string {
  if (value === null) return "n/a";
  return `${Math.round(value).toLocaleString("en-US")} ms`;
}

type SpanRow = { label: string; depth: number; start: number; width: number; tone: string; detail: string };

function buildRows(items: readonly Item[]): SpanRow[] {
  const start = Math.min(...items.map((item) => item.start_timestamp));
  const end = Math.max(...items.map((item) => item.end_timestamp));
  const total = Math.max(end - start, 0.001);
  return [...items]
    .toSorted((left, right) => left.start_timestamp - right.start_timestamp)
    .map((item) => {
      const width = Math.max(((item.end_timestamp - item.start_timestamp) / total) * 100, 0.4);
      const left = ((item.start_timestamp - start) / total) * 100;
      const failed = item.status === "error" || typeof item.attributes["error.type"] === "string";
      const tone = failed
        ? "fail"
        : item.op === "gen_ai.chat"
          ? "chat"
          : item.op === "gen_ai.execute_tool"
            ? "tool"
            : "agent";
      const toolName = item.attributes["gen_ai.tool.name"];
      const tool = typeof toolName === "string" ? toolName : "";
      const tokensIn = item.attributes["gen_ai.usage.input_tokens"];
      const detail =
        item.op === "gen_ai.chat"
          ? `${typeof tokensIn === "number" ? tokensIn.toLocaleString("en-US") : "?"} in`
          : tool.length > 0
            ? tool
            : "";
      return {
        label: item.name || item.op,
        depth: item.parent_span_id === undefined ? 0 : 1,
        start: left,
        width,
        tone,
        detail,
      };
    });
}

function waterfall(items: readonly Item[], title: string): string {
  if (items.length === 0) return `<section><h3>${escapeHtml(title)}</h3><p>No spans recorded.</p></section>`;
  const rows = buildRows(items);
  const bars = rows
    .map(
      (row) =>
        `<div class="row ${row.tone}"><span class="label" style="padding-left:${row.depth * 14}px">${escapeHtml(row.label)}</span>` +
        `<span class="bar" style="left:${row.start.toFixed(2)}%;width:${Math.min(row.width, 100 - row.start).toFixed(2)}%"></span>` +
        `<span class="detail">${escapeHtml(row.detail)}</span></div>`,
    )
    .join("\n");
  return `<section><h3>${escapeHtml(title)}</h3><div class="waterfall">${bars}</div></section>`;
}

function pickRun(runs: readonly RunRecord[], mode: string, fixtureId: string): RunRecord | undefined {
  return runs.find((run) => run.mode === mode && run.fixtureId === fixtureId && run.failure === null);
}

function findingsBlock(text: string): string {
  return `<pre class="audit">${escapeHtml(text)}</pre>`;
}

export async function buildDemo(): Promise<string> {
  const raw: unknown = await Bun.file(join("bench", "results.json")).json();
  const results = ResultsSchema.parse(raw);
  const fixtures = [...new Set(results.runs.map((run) => run.fixtureId))];
  const fixtureId = fixtures[0] ?? "api-db-pool";
  const naive = pickRun(results.runs, "v0-naive", fixtureId);
  const hardened = pickRun(results.runs, "v1-hardened", fixtureId);
  const naiveItems = naive === undefined ? [] : await readLedger(naive.runId);
  const hardenedItems = hardened === undefined ? [] : await readLedger(hardened.runId);
  const naiveReport = audit(naiveItems);
  const hardenedReport = audit(hardenedItems);

  const summary = results.summary;
  const blank: ModeSummary = {
    runs: 0,
    medianInputTokens: null,
    medianOutputTokens: null,
    medianCostUsd: null,
    medianWallMs: null,
    p95ChatMs: null,
    totalFailedTools: 0,
    totalCacheHits: 0,
    medianTurns: null,
    medianMatched: null,
    medianWastedTokens: null,
  };
  const v0 = summary["v0-naive"] ?? blank;
  const v1 = summary["v1-hardened"] ?? blank;
  const saving =
    v0.medianInputTokens !== null && v1.medianInputTokens !== null && v0.medianInputTokens > 0
      ? Math.round((1 - v1.medianInputTokens / v0.medianInputTokens) * 100)
      : null;

  const cards = [
    [
      "Input tokens / run (median)",
      num(v0.medianInputTokens),
      num(v1.medianInputTokens),
      saving === null ? "" : `${saving}% less`,
    ],
    ["Cost / run (median)", usd(v0.medianCostUsd), usd(v1.medianCostUsd), ""],
    ["Wall time / run (median)", ms(v0.medianWallMs), ms(v1.medianWallMs), ""],
    ["Failed tool calls (all runs)", String(v0.totalFailedTools), String(v1.totalFailedTools), ""],
    ["Cache hits (all runs)", String(v0.totalCacheHits), String(v1.totalCacheHits), ""],
    [
      "Answer facts matched (median)",
      `${num(v0.medianMatched)}/${fixtures.length > 0 ? (naive?.required ?? 3) : 3}`,
      `${num(v1.medianMatched)}/${hardened?.required ?? 3}`,
      "",
    ],
  ]
    .map(
      ([name, left, right, note]) =>
        `<tr><th>${escapeHtml(String(name))}</th><td>${escapeHtml(String(left))}</td><td>${escapeHtml(String(right))}</td><td class="note">${escapeHtml(String(note))}</td></tr>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WasteWatch — the agent audits its own traces</title>
<style>
:root{--bg:#0f1117;--panel:#171a23;--ink:#e8eaf0;--dim:#9aa3b2;--chat:#4f8cff;--tool:#37c08b;--agent:#8b5cf6;--fail:#ef4444}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:30px;line-height:1.2;margin:0 0 8px}
h2{font-size:19px;margin:34px 0 10px}
h3{font-size:15px;margin:0 0 8px;color:var(--dim);font-weight:600}
.lede{color:var(--dim);margin:0 0 22px;font-size:16px}
.hero{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:18px 0 8px}
.hero div{background:var(--panel);border:1px solid #232734;border-radius:12px;padding:14px}
.hero b{display:block;font-size:24px;letter-spacing:-.02em}
.hero span{color:var(--dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid #232734;border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid #232734;font-variant-numeric:tabular-nums}
th{color:var(--dim);font-weight:600;font-size:13px}
tr:last-child td,tr:last-child th{border-bottom:0}
.note{color:var(--dim);font-size:13px}
section{background:var(--panel);border:1px solid #232734;border-radius:12px;padding:14px;margin:12px 0}
.waterfall{position:relative}
.row{position:relative;height:24px;display:flex;align-items:center;gap:8px;border-bottom:1px dashed #23273499}
.label{flex:0 0 240px;font-size:12.5px;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar{position:absolute;top:7px;height:10px;border-radius:5px;background:var(--agent);min-width:2px}
.row.chat .bar{background:var(--chat)}.row.tool .bar{background:var(--tool)}.row.fail .bar{background:var(--fail)}
.detail{margin-left:auto;font-size:11.5px;color:var(--dim);font-variant-numeric:tabular-nums}
pre.audit{background:#0b0d13;border:1px solid #232734;border-radius:10px;padding:12px;overflow:auto;font-size:12.5px;line-height:1.5;margin:0;white-space:pre-wrap}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}
footer{margin-top:34px;color:var(--dim);font-size:12.5px}
code{background:#0b0d13;border:1px solid #232734;border-radius:5px;padding:1px 5px}
@media (max-width:820px){.hero{grid-template-columns:repeat(2,1fr)}.cols{grid-template-columns:1fr}.label{flex-basis:150px}}
</style>
</head>
<body>
<main>
<h1>The agent doesn't just send traces to Sentry — it reads them back and stops wasting tokens.</h1>
<p class="lede">WasteWatch triages a log incident with four tools. After every run it re-reads the exact span envelope its SDK sent and turns the waste it finds into the next version's fixes. Same fixtures, same model, ${escapeHtml(String(results.reps))} runs per mode.</p>

<div class="hero">
  <div><span>Input tokens / run</span><b>${saving === null ? "n/a" : `${saving}%`}</b><span>v0 → v1 median</span></div>
  <div><span>Cost / run</span><b>${usd(v1.medianCostUsd)}</b><span>v1 median (${escapeHtml(usd(v0.medianCostUsd))} in v0)</span></div>
  <div><span>Wall time / run</span><b>${ms(v1.medianWallMs)}</b><span>v1 median (${escapeHtml(ms(v0.medianWallMs))} in v0)</span></div>
  <div><span>Failed tool calls</span><b>${v1.totalFailedTools}</b><span>v1 total (${v0.totalFailedTools} in v0)</span></div>
</div>

<h2>What the traces showed</h2>
<table>
<tr><th>Metric</th><th>v0 naive</th><th>v1 hardened</th><th></th></tr>
${cards}
</table>

<h2>Audit of one v0 run — ${escapeHtml(fixtureId)} (${escapeHtml(naive?.runId ?? "no run")})</h2>
<div class="cols">
${waterfall(naiveItems, "v0 span waterfall")}
${findingsBlock(naiveReport.text)}
</div>

<h2>Audit of the same incident in v1 (${escapeHtml(hardened?.runId ?? "no run")})</h2>
<div class="cols">
${waterfall(hardenedItems, "v1 span waterfall")}
${findingsBlock(hardenedReport.text)}
</div>

<footer>
<p>Model <code>${escapeHtml(results.model)}</code> via <code>${escapeHtml(results.endpoint)}</code>, temperature ${escapeHtml(String(results.temperature))}, generated ${escapeHtml(results.generatedAt)}.</p>
<p>Token waste is an estimate (characters / 4) and is labelled as such; token totals, latency and cost come from the spans themselves (<code>gen_ai.usage.*</code>, <code>gen_ai.cost.total_tokens</code>).</p>
<p>Reproduce: <code>bun install &amp;&amp; SENTRY_DSN=&lt;your dsn&gt; bun run bench</code>. Then <code>bun run demo</code> rebuilds this page from your own runs.</p>
</footer>
</main>
</body>
</html>
`;

  await mkdir("demo", { recursive: true });
  const path = join("demo", "index.html");
  await Bun.write(path, html);
  return path;
}
