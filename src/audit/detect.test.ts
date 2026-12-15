import { expect, test } from "bun:test";
import type { Item } from "../telemetry/ledger.ts";
import { audit } from "./report.ts";
import { contextBloat, duplicateToolCalls, estimateTokens, failedToolLoops, retryStorms, totals } from "./detect.ts";

function span(partial: Partial<Item> & { span_id: string; start_timestamp: number; end_timestamp: number }): Item {
  return {
    trace_id: "t1",
    op: "gen_ai.chat",
    name: "chat test",
    status: null,
    attributes: {},
    ...partial,
  };
}

function chat(id: string, start: number, inputTokens: number): Item {
  return span({
    span_id: id,
    op: "gen_ai.chat",
    name: "chat test-model",
    start_timestamp: start,
    end_timestamp: start + 1,
    attributes: { "gen_ai.usage.input_tokens": inputTokens, "gen_ai.usage.output_tokens": 5 },
  });
}

function tool(
  id: string,
  start: number,
  name: string,
  args: string,
  result: string,
  extra: Record<string, string | number> = {},
): Item {
  return span({
    span_id: id,
    op: "gen_ai.execute_tool",
    name: `execute_tool ${name}`,
    start_timestamp: start,
    end_timestamp: start + 0.5,
    attributes: {
      "gen_ai.tool.name": name,
      "gen_ai.tool.call.arguments": args,
      "gen_ai.tool.call.result": result,
      ...extra,
    },
  });
}

test("estimateTokens is characters divided by four", () => {
  expect(estimateTokens("12345678")).toBe(2);
  expect(estimateTokens("")).toBe(0);
});

test("duplicate tool calls are reported once per repeat", () => {
  const items = [
    chat("c1", 1, 100),
    tool("t1", 2, "search_logs", '{"service":"api","query":"pool"}', "a".repeat(400)),
    chat("c2", 3, 150),
    tool("t2", 4, "search_logs", '{"query":"pool","service":"api"}', "a".repeat(400)),
    chat("c3", 5, 200),
  ];
  const findings = duplicateToolCalls(items);
  expect(findings.length).toBe(1);
  expect(findings[0]?.span_ids).toEqual(["t1", "t2"]);
  expect(findings[0]?.tokens_wasted_est).toBe(100);
});

test("cache hits are not counted as duplicates", () => {
  const items = [
    tool("t1", 2, "service_health", '{"service":"api"}', "x"),
    tool("t2", 4, "service_health", '{"service":"api"}', "x", { "wastewatch.cache_hit": "true" }),
    chat("c3", 5, 50),
  ];
  expect(duplicateToolCalls(items).length).toBe(0);
});

test("retry storms need a second attempt on the same call", () => {
  const items = [
    tool("t1", 1, "service_health", '{"service":"api"}', "429", { "wastewatch.attempt": 1 }),
    tool("t2", 2, "service_health", '{"service":"api"}', "429", { "wastewatch.attempt": 2 }),
    tool("t3", 3, "service_health", '{"service":"api"}', "ok", { "wastewatch.attempt": 3 }),
  ];
  const findings = retryStorms(items);
  expect(findings.length).toBe(1);
  expect(findings[0]?.span_ids.length).toBe(2);
});

test("context bloat needs a single result to dominate the next request", () => {
  const items = [
    tool("t1", 1, "fetch_runbook", '{"service":"db"}', "b".repeat(2000)),
    chat("c2", 2, 1000),
    chat("c3", 3, 1200),
  ];
  const findings = contextBloat(items);
  expect(findings.length).toBe(1);
  expect(findings[0]?.tokens_wasted_est).toBeGreaterThan(0);
});

test("failed tool loops group by tool and error type", () => {
  const items = [
    tool("t1", 1, "fetch_runbook", '{"service":"db"}', "bad", { "error.type": "invalid_tool_args" }),
    chat("c2", 2, 300),
    tool("t2", 3, "fetch_runbook", '{"service":"db"}', "bad", { "error.type": "invalid_tool_args" }),
    chat("c3", 4, 400),
  ];
  const findings = failedToolLoops(items);
  expect(findings.length).toBe(1);
  expect(findings[0]?.tokens_wasted_est).toBe(300);
});

test("audit separates measured totals from the waste estimate", () => {
  const items = [
    tool("t1", 1, "fetch_runbook", '{"service":"db"}', "b".repeat(2000)),
    chat("c2", 2, 1000),
    tool("t2", 3, "fetch_runbook", '{"service":"db"}', "b".repeat(2000), { "error.type": "tool_error" }),
  ];
  const report = audit(items, 0.000002);
  expect(report.measured.inputTokens).toBe(1000);
  expect(report.measured.chats).toBe(1);
  expect(report.measured.failedTools).toBe(1);
  expect(report.measured.estWastedTokens).toBeGreaterThan(0);
  expect(report.text).toContain("measured:");
  expect(report.text).toContain("estimated waste:");
});

test("totals sum usage and cost across chat spans", () => {
  const priced = chat("c1", 1, 100);
  priced.attributes["gen_ai.cost.total_tokens"] = 0.0001;
  const items = [
    priced,
    chat("c2", 2, 200),
    tool("t1", 3, "service_health", "{}", "x", { "wastewatch.cache_hit": "true" }),
  ];
  const result = totals(items);
  expect(result.inputTokens).toBe(300);
  expect(result.cacheHits).toBe(1);
  expect(result.costUsd).toBeCloseTo(0.0001, 6);
});
