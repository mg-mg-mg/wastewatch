import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { audit } from "../audit/report.ts";
import { meteredPairs, ResultsSchema } from "../bench.ts";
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

function percentChange(before: number | null, after: number | null): string {
  if (before === null || after === null) return "n/a";
  if (before === after) return "unchanged";
  if (before <= 0) return "n/a";
  const change = (Math.abs(after - before) / before) * 100;
  const direction = after > before ? "more" : "less";
  return change < 1 ? `less than 1% ${direction}` : `${Math.round(change)}% ${direction}`;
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
        `<span class="track"><span class="bar" style="left:min(${row.start.toFixed(2)}%,100% - 2px);width:${Math.min(row.width, 100 - row.start).toFixed(2)}%"></span></span>` +
        `<span class="detail">${escapeHtml(row.detail)}</span></div>`,
    )
    .join("\n");
  return `<section><h3>${escapeHtml(title)}</h3><div class="waterfall">${bars}</div></section>`;
}

function findingsBlock(text: string): string {
  return `<pre class="audit">${escapeHtml(text)}</pre>`;
}

export async function buildDemo(): Promise<string> {
  const raw: unknown = await Bun.file(join("bench", "results.json")).json();
  const results = ResultsSchema.parse(raw);
  const fixtureCount = new Set(results.runs.map((run) => run.fixtureId)).size;
  const [naive, hardened] = meteredPairs(results.runs)[0] ?? [];
  const v0 = results.paired?.["v0-naive"];
  const v1 = results.paired?.["v1-hardened"];
  const pairs = results.paired?.pairs ?? 0;
  const allV0 = results.summary["v0-naive"];
  const allV1 = results.summary["v1-hardened"];
  const beforeInput = v0?.medianInputTokens ?? null;
  const afterInput = v1?.medianInputTokens ?? null;
  const inputDelta = percentChange(beforeInput, afterInput);
  const beforeCost = v0?.medianCostUsd ?? null;
  const afterCost = v1?.medianCostUsd ?? null;
  const costChange = beforeCost === null || afterCost === null ? null : afterCost - beforeCost;
  const costDelta =
    costChange === null
      ? "n/a"
      : costChange === 0
        ? "Same cost"
        : `${usd(Math.abs(costChange))} ${costChange > 0 ? "more" : "less"}`;

  const cards = [
    ["Input tokens / run (median)", num(beforeInput), num(afterInput), inputDelta],
    ["Cost / run (median)", usd(beforeCost), usd(afterCost), costDelta],
    ["Wall time / run (median)", ms(v0?.medianWallMs ?? null), ms(v1?.medianWallMs ?? null), ""],
    ["Completed runs with successful SDK flush", String(allV0.evidenceRuns), String(allV1.evidenceRuns), ""],
    ["Fully metered runs", String(allV0.meteredRuns), String(allV1.meteredRuns), ""],
    ["Fully priced runs", String(allV0.pricedRuns), String(allV1.pricedRuns), ""],
    ["Incomplete runs", String(allV0.failedRuns), String(allV1.failedRuns), ""],
    ["Failed tool spans", num(v0?.totalFailedTools ?? null), num(v1?.totalFailedTools ?? null), ""],
    ["Cache hits", num(v0?.totalCacheHits ?? null), num(v1?.totalCacheHits ?? null), ""],
    ["Answer facts matched (median)", num(v0?.medianMatched ?? null), num(v1?.medianMatched ?? null), ""],
  ]
    .map(
      ([name, left, right, note]) =>
        `<tr><th>${escapeHtml(String(name))}</th><td>${escapeHtml(String(left))}</td><td>${escapeHtml(String(right))}</td><td class="note">${escapeHtml(String(note))}</td></tr>`,
    )
    .join("\n");

  let examples =
    "<h2>Example traces</h2><p>No fully metered pair is available for the same fixture and repetition.</p>";
  if (naive !== undefined && hardened !== undefined) {
    const [naiveItems, hardenedItems] = await Promise.all([readLedger(naive.runId), readLedger(hardened.runId)]);
    examples = `
<h2>Example traces for ${escapeHtml(naive.fixtureId)}, repetition ${naive.repetition}</h2>
<p>These traces and audits use the first eligible pair.</p>
<div class="cols">
${waterfall(naiveItems, `v0 span waterfall (${naive.runId})`)}
${findingsBlock(audit(naiveItems).text)}
</div>
<div class="cols">
${waterfall(hardenedItems, `v1 span waterfall (${hardened.runId})`)}
${findingsBlock(audit(hardenedItems).text)}
</div>`;
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>WasteWatch: an agent that audits its own Sentry traces</title>
<style>
:root{--bg:#0f1117;--panel:#171a23;--ink:#e8eaf0;--dim:#9aa3b2;--chat:#4f8cff;--tool:#37c08b;--agent:#8b5cf6;--fail:#ef4444}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 20px 64px;overflow-wrap:anywhere}
.hero>*,.cols>*,.row>*{min-width:0}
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
.note,.legend{color:var(--dim);font-size:13px}
section{background:var(--panel);border:1px solid #232734;border-radius:12px;padding:14px;margin:12px 0}
.row{display:grid;grid-template-columns:min(240px,50%) 1fr 84px;min-height:24px;align-items:center;gap:8px;border-bottom:1px dashed #23273499}
.label{font-size:12.5px}
.track{position:relative;height:10px;border-radius:5px;background:#23273499}
.bar{position:absolute;inset-block:0;border-radius:5px;background:var(--agent);min-width:2px}
.row.chat .bar{background:var(--chat)}.row.tool .bar{background:var(--tool)}.row.fail .bar{background:var(--fail)}
.detail{text-align:right;font-size:11.5px;color:var(--dim);font-variant-numeric:tabular-nums}
pre.audit{background:#0b0d13;border:1px solid #232734;border-radius:10px;padding:12px;overflow:auto;font-size:12.5px;line-height:1.5;margin:0;white-space:pre-wrap}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}
footer{margin-top:34px;color:var(--dim);font-size:12.5px}
footer a{color:inherit;text-decoration:underline}
code{background:#0b0d13;border:1px solid #232734;border-radius:5px;padding:1px 5px}
@media (max-width:820px){.hero{grid-template-columns:repeat(2,1fr)}.cols{grid-template-columns:1fr}}
@media (min-width:601px){tr:first-child th,td{white-space:nowrap}}
@media (max-width:600px){
  table,tbody{display:block}
  tr{display:grid;grid-template-columns:1fr 1.1fr 1fr;align-items:baseline;padding:9px 12px;border-bottom:1px solid #232734}
  tr:last-child{border:0}
  th,td{border:0;padding:0}
  tr:first-child th:first-child{position:absolute;clip-path:inset(50%)}
  tr:not(:first-child) th{grid-column:1/-1}
  .row{grid-template-columns:1fr 84px;row-gap:3px;padding:6px 0}
  .label{grid-column:1/-1}
}
@media (max-width:360px){main{padding-inline:12px}.hero b{font-size:20px}}
</style>
</head>
<body>
<main>
<h1>WasteWatch estimates repeated input from local spans</h1>
<p class="lede">WasteWatch uses Sentry Agent Tracing to record model calls, tool calls and reported token usage for the naive and hardened policies, then builds the waterfalls below from the SDK’s local ledger. The agent attempts synthetic incident triage with four local tools. Two fixed policies use the same fixtures, requested model and starting prompt. Later history and returned models can differ. The benchmark grid covers ${fixtureCount} ${fixtureCount === 1 ? "fixture" : "fixtures"} × 2 modes × ${results.reps} ${results.reps === 1 ? "repetition" : "repetitions"}. The report includes ${results.runs.length} recorded runs.</p>

<div class="hero">
  <div><span>Input tokens / run</span><b>${inputDelta}</b><span>v0 → v1 median</span></div>
  <div><span>Cost / run</span><b>${costDelta}</b><span>v0 → v1 median</span></div>
  <div><span>Wall time / run</span><b>${ms(v1?.medianWallMs ?? null)}</b><span>v1 median (${escapeHtml(ms(v0?.medianWallMs ?? null))} in v0)</span></div>
  <div><span>Failed tool spans</span><b>${num(v1?.totalFailedTools ?? null)}</b><span>v1 total (${num(v0?.totalFailedTools ?? null)} in v0)</span></div>
</div>
<p class="legend"><strong>v0 naive</strong> repeats identical reads, runs valid batches serially and allows up to five attempts per tool call on a 429 error. <strong>v1 hardened</strong> caches successful reads, asks the model to fix the injected malformed argument and runs valid batches in parallel. It retries a call that gets a 429 at most once, after a 500 ms wait, stops repeated failures sooner and limits turns and input tokens.</p>

<h2>What the traces showed</h2>
<p>Comparison uses ${pairs} fully metered ${pairs === 1 ? "pair" : "pairs"} with completed runs and successful SDK flushes. The cards use all eligible pairs. Run counts in the table cover all recorded runs.</p>
<table>
<tr><th>Metric</th><th>v0 naive</th><th>v1 hardened</th><th>Change</th></tr>
${cards}
</table>

${examples}

<footer>
<p>Requested model <code>${escapeHtml(results.model)}</code> via <code>${escapeHtml(results.endpoint)}</code>, temperature ${escapeHtml(String(results.temperature))}, generated ${escapeHtml(results.generatedAt)}.</p>
<p>Repeated input is estimated by dividing result length in characters by four and rounding up. Token totals sum reported <code>gen_ai.usage.*</code> counts, and costs use <code>gen_ai.cost.total_tokens</code>. A change from zero input to nonzero has no percentage. Paired cost requires full pricing and an explicit null price assumption. Run wall time comes from a local timer.</p>
<p>Configure the endpoint, model and credentials as described in the README. Run <code>bun install</code>, <code>bun run bench</code> and <code>bun run demo</code> to build a report from your own runs.</p>
<p><a href="https://github.com/mg-mg-mg/wastewatch">Code (MIT) and setup</a> · <a href="https://dev.to/challenges/sentry-2026-12-02">Sentry Agent Tracing Challenge page</a></p>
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
