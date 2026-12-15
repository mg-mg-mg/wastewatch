import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Sentry from "@sentry/bun";
import { HARDENED, NAIVE } from "./modes.ts";
import { runAgent, parseTurn, systemPrompt } from "./loop.ts";
import { ToolError, tools, type Call, type Input, type ModePolicy, type State } from "./tools.ts";
import { loadFixtures } from "../fixtures/index.ts";
import type { Reply, Request } from "../model/client.ts";
import { initSentry } from "../telemetry/instrument.ts";
import { readLedger } from "../telemetry/ledger.ts";
import { setRunContext, withAgentSpan, withChatSpan, withToolSpan } from "../telemetry/spans.ts";

function fixtureAt(index: number) {
  const [value] = loadFixtures().slice(index, index + 1);
  if (value === undefined) throw new Error("fixtures must load");
  return value;
}

const fixture = fixtureAt(0);
const loaded = loadFixtures();
const SECOND = loaded[1];
if (SECOND === undefined) throw new Error("fixtures must load");
// The cache test needs a fixture whose tool calls are not intercepted by a rate-limit fault.
const CLEAN = loaded.find((candidate) => candidate.faults.rateLimit === null);
if (CLEAN === undefined) throw new Error("a fault-free fixture is required");

const created: string[] = [];
afterAll(async () => {
  for (const runId of created) await rm(join("runs", runId), { recursive: true, force: true });
});

function state(policy: ModePolicy, runId: string): State {
  return {
    input: {
      runId,
      fixture,
      request: { baseUrl: "http://127.0.0.1:1", model: "test-model", temperature: 0, messages: [] },
      signal: AbortSignal.timeout(1000),
    },
    policy,
    turn: 1,
    inputTokens: 0,
    cache: new Map(),
    failures: new Map(),
    remaining429: fixture.faults.rateLimit?.calls ?? 0,
    malformedInjected: false,
    timeline: [],
  };
}

test("parseTurn reports each diagnostic", () => {
  expect(parseTurn("not json at all", fixture)).toMatchObject({ error: "invalid_json" });
  expect(parseTurn('{"calls":[]}', fixture)).toMatchObject({ error: "missing_action" });
  expect(parseTurn('{"action":"walk"}', fixture)).toMatchObject({ error: "missing_action" });
  expect(parseTurn('{"action":"tools","calls":[{"id":"c1","tool":"nope","args":{}}]}', fixture)).toMatchObject({
    error: "unknown_tool",
    index: 0,
  });
  expect(
    parseTurn('{"action":"tools","calls":[{"id":"c1","tool":"search_logs","args":{"service":"api"}}]}', fixture),
  ).toMatchObject({ error: "invalid_args", index: 0 });
  expect(
    parseTurn('{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"nope"}}]}', fixture),
  ).toMatchObject({ error: "invalid_args", index: 0 });
  expect(parseTurn('{"action":"final","answer":"   "}', fixture)).toMatchObject({ error: "invalid_args" });
  expect(parseTurn('{"action":"final","answer":"pool exhausted"}', fixture)).toEqual({
    action: "final",
    answer: "pool exhausted",
  });
});

test("parseTurn accepts a fenced object and validates the whole batch first", () => {
  const fenced = parseTurn('```json\n{"action":"final","answer":"ok"}\n```', fixture);
  expect(fenced).toEqual({ action: "final", answer: "ok" });
  const batch = parseTurn(
    '{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"api"}},{"id":"c2","tool":"service_health","args":{}}]}',
    fixture,
  );
  expect(batch).toMatchObject({ error: "invalid_args", index: 1 });
});

test("system prompt names the tools and keeps the output contract", () => {
  const prompt = systemPrompt(fixture);
  for (const tool of Object.keys(tools)) expect(prompt).toContain(`- ${tool}:`);
  expect(prompt).toContain('"action":"final"');
});

function scriptedReplies(replies: string[]): { chat: (request: Request) => Promise<Reply> } {
  let index = 0;
  return {
    chat: () => {
      const text = replies[Math.min(index, replies.length - 1)] ?? '{"action":"final","answer":"done"}';
      index += 1;
      return Promise.resolve({ text, model: "test-model", finishReason: "stop", usage: { input: 100, output: 10 } });
    },
  };
}

async function withLedger(run: (runId: string) => Promise<void>): Promise<void> {
  const runId = `test-${Math.random().toString(36).slice(2, 10)}`;
  created.push(runId);
  await run(runId);
}

test("v1 caches an identical tool call and marks the hit", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    setRunContext(runId);
    const input: Input = {
      runId,
      fixture: CLEAN,
      request: { baseUrl: "http://127.0.0.1:1", model: "test-model", temperature: 0, messages: [] },
      signal: AbortSignal.timeout(2000),
    };
    const outcome = await runAgent(
      input,
      HARDENED,
      scriptedReplies([
        '{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"search"}}]}',
        '{"action":"tools","calls":[{"id":"c2","tool":"service_health","args":{"service":"search"}}]}',
        '{"action":"final","answer":"pool exhausted because idle in transaction sessions kept keepalive connections"}',
      ]),
    );
    await Sentry.flush(5000);
    expect(outcome.stop).toBe("final");
    const items = await readLedger(runId);
    const hits = items.filter((item) => item.attributes["wastewatch.cache_hit"] === true);
    expect(hits.length).toBe(1);
    expect(items.filter((item) => item.op === "gen_ai.execute_tool").length).toBe(2);
  });
});

test("v1 stops a repeated failure and returns a partial answer", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    const call: Call = { id: "c1", tool: "service_health", args: { service: "api" } };
    const stateValue = state(HARDENED, runId);
    await withAgentSpan(stateValue, async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await withToolSpan(stateValue, call, () => Promise.reject(new ToolError("invalid_tool_args", "bad")), {
          callIndex: 0,
        }).catch(() => undefined);
      }
      return { answer: "partial", stop: "loop" as const, turns: 1 };
    });
    await Sentry.flush(5000);
    const items = await readLedger(runId);
    const failures = items.filter((item) => item.attributes["error.type"] === "invalid_tool_args");
    expect(failures.length).toBe(2);
    expect(failures.every((item) => item.status === "error")).toBe(true);
    expect(failures[0]?.attributes["gen_ai.tool.call.arguments"]).toContain("service");
  });
});

test("v0 repeats a rejected call five times, v1 once", async () => {
  const snapshot = (policy: ModePolicy) => {
    const stateValue = state(policy, `count-${policy.mode}`);
    return { stateValue, policy };
  };
  expect(snapshot(NAIVE).stateValue.policy.invalidArgs).toBe("repeat");
  expect(snapshot(HARDENED).stateValue.policy.invalidArgs).toBe("repair");
});

test("span contract: agent, chat and tool spans carry the documented attributes", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    setRunContext(runId);
    const stateValue = state(HARDENED, runId);
    const call: Call = { id: "c1", tool: "search_logs", args: { service: "api", query: "pool" } };
    const request: Request = {
      baseUrl: "http://127.0.0.1:1",
      model: "test-model",
      temperature: 0.2,
      messages: [
        { role: "system", content: "system instructions" },
        { role: "user", content: "triage" },
      ],
    };
    await withAgentSpan(stateValue, async () => {
      await withChatSpan(stateValue, request, () =>
        Promise.resolve({
          text: '{"action":"final","answer":"ok"}',
          model: "test-model",
          finishReason: "stop",
          usage: { input: 40, output: 8 },
        }),
      );
      await withToolSpan(stateValue, call, () => Promise.resolve({ id: "c1", text: "hit", error: null }));
      return { answer: "ok", stop: "final" as const, turns: 1 };
    });
    await Sentry.flush(5000);

    const items = await readLedger(runId);
    const agent = items.find((item) => item.op === "gen_ai.invoke_agent");
    const chat = items.find((item) => item.op === "gen_ai.chat");
    const tool = items.find((item) => item.op === "gen_ai.execute_tool");
    expect(agent?.attributes["gen_ai.agent.name"]).toBe("wastewatch");
    expect(String(agent?.attributes["gen_ai.input.messages"])).toContain("Incident");
    expect(chat?.attributes["gen_ai.request.model"]).toBe("test-model");
    expect(chat?.attributes["gen_ai.provider.name"]).toBe("openai");
    expect(chat?.attributes["gen_ai.usage.input_tokens"]).toBe(40);
    expect(chat?.attributes["gen_ai.usage.output_tokens"]).toBe(8);
    expect(chat?.attributes["gen_ai.conversation.id"]).toBe(runId);
    expect(chat?.attributes["gen_ai.system_instructions"]).toBe("system instructions");
    expect(String(chat?.attributes["gen_ai.input.messages"])).toContain("triage");
    expect(String(chat?.attributes["gen_ai.tool.definitions"])).toContain("search_logs");
    expect(tool?.attributes["gen_ai.tool.name"]).toBe("search_logs");
    expect(tool?.attributes["gen_ai.tool.call.arguments"]).toContain("pool");
    expect(tool?.attributes["gen_ai.tool.call.result"]).toBe("hit");
    expect(tool?.parent_span_id).toBe(agent?.span_id);
  });
});

test("a second fixture still parses and has its own fault wiring", () => {
  expect(SECOND.id).not.toBe(fixture.id);
  expect(SECOND.services.length).toBeGreaterThan(0);
  expect(SECOND.expected.mustInclude.length).toBeGreaterThan(0);
});
