import { expect, test } from "bun:test";
import type { Item } from "../telemetry/ledger.ts";
import { audit } from "./report.ts";
import { contextBloat, duplicateToolCalls, estimateTokens, failedToolLoops, retryStorms, totals } from "./detect.ts";

function chat(spanId: string, start: number, inputTokens: number | null, results: Record<string, string> = {}): Item {
  return {
    span_id: spanId,
    trace_id: "trace",
    op: "gen_ai.chat",
    name: "chat test-model",
    status: null,
    start_timestamp: start,
    end_timestamp: start + 1,
    attributes: {
      "gen_ai.response.model": "test-model",
      ...(inputTokens === null ? {} : { "gen_ai.usage.input_tokens": inputTokens, "gen_ai.usage.output_tokens": 5 }),
      "gen_ai.input.messages": JSON.stringify([
        {
          role: "tool",
          parts: Object.entries(results).map(([id, content]) => ({ type: "tool_call_response", id, content })),
        },
      ]),
    },
  };
}

function tool(
  id: string,
  start: number,
  name: string,
  args: string,
  result: string,
  extra: Item["attributes"] = {},
): Item {
  return {
    span_id: id,
    trace_id: "trace",
    op: "gen_ai.execute_tool",
    name: `execute_tool ${name}`,
    status: null,
    start_timestamp: start,
    end_timestamp: start + 0.5,
    attributes: {
      "wastewatch.call_id": id,
      "gen_ai.tool.name": name,
      "gen_ai.tool.call.arguments": args,
      "gen_ai.tool.call.result": result,
      ...extra,
    },
  };
}

test("estimateTokens is characters divided by four", () => {
  expect(estimateTokens("12345678")).toBe(2);
  expect(estimateTokens("")).toBe(0);
});

test("duplicates charge only chats that carried the repeated call's result", () => {
  const payload = 'log "429"\n'.repeat(40);
  const items = [
    tool("t1", 1, "search_logs", '{"service":"api","query":"pool"}', payload),
    chat("c1", 2, 200, { t1: payload }),
    tool("t2", 3, "search_logs", '{"query":"pool","service":"api"}', payload),
    chat("c2", 4, 200, { t1: payload }),
    chat("c3", 5, 300, { t1: payload, t2: payload }),
    chat("c4", 6, 300, { t1: payload, t2: payload }),
    tool("t3", 7, "search_logs", '{"service":"api","query":"pool"}', payload),
    chat("c5", 8, 300, { t1: payload, t2: payload }),
  ];
  const findings = duplicateToolCalls(items);
  expect(findings).toHaveLength(2);
  expect(findings[0]).toMatchObject({ span_ids: ["t1", "t2"], tokens_wasted_est: 3 * estimateTokens(payload) });
  expect(findings[1]).toMatchObject({ span_ids: ["t1", "t3"], tokens_wasted_est: 0 });
  expect(findings[1]?.sentence).toContain("repeat cost no model tokens");
  const report = audit(items, 2 / 1_000_000);
  expect(report.findings.filter(({ pattern }) => pattern === "context_bloat")).toMatchObject([
    { span_ids: ["t1", "c1"], tokens_wasted_est: 4 * estimateTokens(payload) },
  ]);
  expect(report.measured.estWastedTokens).toBe(7 * estimateTokens(payload));
  expect(report.text).toContain(
    "estimated waste: 700 tokens (share: 54% of measured input) · $0.001400 at $2/M input tokens",
  );
});

test("a failed repeat of a successful tool call is not a duplicate", () => {
  const failed = { ...tool("t2", 2, "search_logs", "{}", "Tool search_logs failed: 429"), status: "error" };
  expect(duplicateToolCalls([tool("t1", 1, "search_logs", "{}", "logs"), failed])).toHaveLength(0);
});

test.each([{}, { "wastewatch.read_only": false }])(
  "timeline writes accrue no duplicate or bloat charge (%j)",
  (extra) => {
    const args = '{"service":"api","note":"pool recovered"}';
    const report = audit([
      tool("t1", 1, "post_timeline", args, "ok", extra),
      tool("t2", 2, "post_timeline", args, "ok", extra),
      chat("c3", 3, 2, { t2: "ok" }),
      chat("c4", 4, 2, { t2: "ok" }),
    ]);
    expect(report.findings).toHaveLength(0);
    expect(report.measured.estWastedTokens).toBe(0);
  },
);

test("a duplicate result is charged once per responding model turn", () => {
  const payload = "log lines";
  const repeats = [tool("t1", 1, "search_logs", "{}", payload), tool("t2", 2, "search_logs", "{}", payload)];
  const failed = chat("c1", 3, null, { t2: payload });
  failed.status = "error";
  delete failed.attributes["gen_ai.response.model"];
  expect(duplicateToolCalls([...repeats, failed])).toMatchObject([{ tokens_wasted_est: 0 }]);

  const first = chat("c2", 4, 100, { t2: payload });
  delete first.attributes["gen_ai.response.model"];
  first.attributes["gen_ai.output.messages"] = "[]";
  const second = chat("c3", 5, 100, { t2: payload });
  first.attributes["wastewatch.turn"] = 3;
  second.attributes["wastewatch.turn"] = 3;
  expect(duplicateToolCalls([...repeats, first])).toMatchObject([{ tokens_wasted_est: estimateTokens(payload) }]);
  expect(duplicateToolCalls([...repeats, first, second])).toMatchObject([
    { tokens_wasted_est: estimateTokens(payload) },
  ]);
});

test("boolean cache hits are counted and skipped as duplicates", () => {
  const items = [
    tool("t1", 2, "service_health", "{}", "healthy"),
    tool("t2", 4, "service_health", "{}", "cached: same result as call t1 (7 chars)", {
      "wastewatch.cache_hit": true,
      "wastewatch.source_call_id": "t1",
    }),
    chat("c3", 5, 100),
  ];
  expect(duplicateToolCalls(items)).toHaveLength(0);
  expect(totals(items).cacheHits).toBe(1);
});

test("legacy string cache hits are still recognized", () => {
  const items = [
    tool("t1", 2, "service_health", "{}", "healthy"),
    tool("t2", 4, "service_health", "{}", "healthy", { "wastewatch.cache_hit": "true" }),
  ];
  expect(duplicateToolCalls(items)).toHaveLength(0);
  expect(totals(items).cacheHits).toBe(1);
});

test("retry storms group only consecutive failed retries of the same call", () => {
  const attempt = (id: string, start: number, callId: string, index: number, failed: boolean) =>
    tool(id, start, "service_health", '{"service":"api"}', failed ? "429" : "ok", {
      "wastewatch.call_id": callId,
      "wastewatch.attempt": index,
      ...(failed ? { "error.type": "429" } : {}),
    });
  const items = [
    attempt("t1", 1, "c1", 1, true),
    attempt("t2", 2, "c1", 2, true),
    attempt("t3", 3, "c2", 2, true),
    attempt("t4", 4, "c1", 3, true),
    attempt("t5", 5, "c1", 4, false),
    attempt("t6", 6, "c1", 5, true),
    attempt("t7", 7, "c1", 7, true),
  ];
  const findings = retryStorms(items);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ span_ids: ["t2", "t4"], tokens_wasted_est: 0 });
  expect(findings[0]?.sentence).toContain("2 consecutive failed attempts");
  expect(findings[0]?.sentence).toContain("2500 ms");
});

test("context bloat uses the next chat's usage and counts only verified copies after first delivery", () => {
  const payload = "b".repeat(2000);
  const source = tool("t1", 1, "fetch_runbook", '{"service":"db"}', payload);
  const failed = chat("failed", 1.5, null, { t1: payload });
  delete failed.attributes["gen_ai.response.model"];
  const next = chat("c1", 2, 1000, { t1: payload });
  const later = chat("c2", 3, 2000, { t1: payload });
  later.attributes["wastewatch.turn"] = 3;
  const retry = { ...later, span_id: "retry" };
  const findings = contextBloat([later, source, chat("c3", 4, 1200), next]);
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ span_ids: ["t1", "c1"], tokens_wasted_est: 500 });
  expect(contextBloat([source, failed, next, later, retry])).toEqual(findings);
  expect(contextBloat([source, chat("c0", 1.5, 2000), next, later])).toHaveLength(0);
});

test("a bare source call ID earns no context bloat charge even with its source span", () => {
  const reference = "cached: same result as call c1 (3184 chars)";
  const hit = tool("t2", 2, "fetch_runbook", "{}", reference, {
    "wastewatch.call_id": "c2",
    "wastewatch.cache_hit": true,
    "wastewatch.source_call_id": "c1",
  });
  const items = [
    hit,
    chat("c3", 3, 20, { c1: "original result", c2: reference }),
    chat("c4", 4, 20, { c1: "c1" }),
    chat("c5", 5, 20, { c2: "c1" }),
  ];
  expect(contextBloat(items)).toHaveLength(0);
  const source = tool("t1", 1, "fetch_runbook", "{}", "original result", { "wastewatch.call_id": "c1" });
  expect(contextBloat([source, ...items])).toHaveLength(0);
});

test("a full cache reference is charged once when repeated after its first delivery", () => {
  const reference = "cached: same result as call c1 (3184 chars)";
  const hit = tool("t2", 2, "fetch_runbook", "{}", reference, {
    "wastewatch.call_id": "c2",
    "wastewatch.cache_hit": true,
    "wastewatch.source_call_id": "c1",
    "wastewatch.read_only": true,
  });
  const first = chat("c3", 3, 20, { c2: reference });
  expect(contextBloat([hit, first])).toHaveLength(0);
  expect(contextBloat([hit, first, chat("c4", 4, 20, { c2: reference })])).toMatchObject([
    { tokens_wasted_est: estimateTokens(reference) },
  ]);
});

test("flat and unparseable chat inputs cannot prove delivery of escaped result text", () => {
  const payload = 'log "429"\n'.repeat(40);
  const source = tool("t1", 1, "search_logs", "{}", payload);
  const first = chat("c1", 2, 200);
  first.attributes["gen_ai.input.messages"] = JSON.stringify([{ role: "tool", content: payload }]);
  const second = chat("c2", 3, 200);
  second.attributes["gen_ai.input.messages"] = `${first.attributes["gen_ai.input.messages"]}invalid`;
  const delivered = chat("c3", 4, 200, { t1: payload });
  expect(contextBloat([source, first, second, delivered])).toHaveLength(0);
});

test("indistinguishable tool spans cannot both claim the same response", () => {
  const payload = "a".repeat(400);
  const items = [
    tool("t1", 1, "fetch_runbook", "{}", payload, { "wastewatch.call_id": null }),
    tool("t2", 2, "fetch_runbook", "{}", payload, { "wastewatch.call_id": null }),
    chat("c1", 3, 200, { t1: payload }),
    chat("c2", 4, 200, { t1: payload }),
  ];
  expect(audit(items).measured.estWastedTokens).toBe(0);
});

test("failed tool loops group by tool and error and report intervening model calls separately", () => {
  const items = [
    tool("t1", 1, "fetch_runbook", '{"service":"db"}', "bad", { "error.type": "invalid_tool_args" }),
    chat("c2", 2, 300),
    tool("t2", 3, "fetch_runbook", '{"service":"db"}', "bad", { "error.type": "invalid_tool_args" }),
    chat("c3", 4, 400),
  ];
  const findings = failedToolLoops(items);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.tokens_wasted_est).toBe(0);
  expect(findings[0]?.sentence).toContain("1 model call(s)");
  expect(findings[0]?.sentence).toContain("counted separately");
});

test("checkout-429 retries and a single delivery add no estimated waste", () => {
  const args = '{"service":"payment","query":"429"}';
  const payload = "429 log line\n".repeat(14);
  const attempts = [1, 2, 3, 4].map((attempt) =>
    tool(`t${attempt}`, attempt + 1, "search_logs", args, attempt === 4 ? payload : "", {
      "wastewatch.call_id": "c1",
      "wastewatch.attempt": attempt,
      ...(attempt < 4 ? { "error.type": "429" } : {}),
    }),
  );
  const report = audit([chat("before", 1, 100), ...attempts, chat("after", 6, 100, { c1: payload })]);
  expect(report.findings.map(({ pattern }) => pattern)).toEqual(["retry_storm", "failed_tool_loop"]);
  expect(report.measured.failedTools).toBe(3);
  expect(report.measured.estWastedTokens).toBe(0);
});

test("the audit shows usage coverage and only prints a share with full coverage", () => {
  const priced = chat("c1", 1, 100);
  priced.attributes["gen_ai.response.model"] = "gpt-4.1";
  priced.attributes["gen_ai.cost.total_tokens"] = 0.0001;
  const items = [priced, chat("c2", 2, 200), chat("c3", 3, 0)];
  const complete = audit(items);
  expect(complete.text).toContain("input 300 tokens from 3 of 3 model calls");
  expect(complete.text).toContain("share: 0%");
  const partial = audit([...items, chat("c4", 4, null)]);
  expect(partial.measured).toMatchObject({ inputTokens: 300, chatsWithUsage: 3, chats: 4, costUsd: 0.0001 });
  expect(partial.text.split("\n").slice(2, 5)).toEqual([
    "measured: input 300 tokens from 3 of 4 model calls · output 15 tokens",
    "calculated: cost $0.000100 from published per-million prices for 1 of 4 model calls",
    "estimated waste: 0 tokens (share: n/a)",
  ]);
  const unknown = chat("c5", 5, 100);
  unknown.attributes["gen_ai.cost.total_tokens"] = 0.0002;
  expect(audit([unknown]).text).toContain("\ncalculated: cost n/a\n");
});
