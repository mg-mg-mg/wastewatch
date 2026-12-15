import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Sentry from "@sentry/bun";
import { HARDENED, NAIVE } from "./modes.ts";
import { runAgent, parseTurn, systemPrompt } from "./loop.ts";
import { tools, type Call, type Input, type ModePolicy, type State } from "./tools.ts";
import { loadFixtures } from "../fixtures/index.ts";
import { duplicateToolCalls, estimateTokens } from "../audit/detect.ts";
import { audit } from "../audit/report.ts";
import { ModelError, type Reply, type Request } from "../model/client.ts";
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
  try {
    await run(runId);
  } finally {
    await Sentry.close(5000);
  }
}

test("v1 sends a short reference on an identical read and records one cache hit", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    setRunContext(runId);
    const input: Input = {
      runId,
      fixture: CLEAN,
      request: { baseUrl: "http://127.0.0.1:1", model: "test-model", temperature: 0, messages: [] },
      signal: AbortSignal.timeout(2000),
    };
    const scripted = scriptedReplies([
      '{"action":"tools","calls":[{"id":"c1","tool":"fetch_runbook","args":{"service":"search"}}]}',
      '{"action":"tools","calls":[{"id":"c2","tool":"fetch_runbook","args":{"service":"search"}}]}',
      '{"action":"final","answer":"the search index is stale"}',
    ]);
    let inputMessages: Request["messages"] = [];
    const outcome = await runAgent(input, HARDENED, {
      chat(request) {
        inputMessages = [...request.messages];
        return scripted.chat(request);
      },
    });
    await Sentry.flush(5000);
    expect(outcome.stop).toBe("final");
    const items = await readLedger(runId);
    const reads = items.filter((item) => item.op === "gen_ai.execute_tool");
    const hits = reads.filter((item) => item.attributes["wastewatch.cache_hit"] === true);
    const executed = reads.filter((item) => item.attributes["wastewatch.cache_hit"] !== true);
    expect(hits).toHaveLength(1);
    expect(executed).toHaveLength(1);
    const payload = CLEAN.runbooks["search"] ?? "";
    const reference = `cached: same result as call c1 (${payload.length} chars)`;
    expect(reference.length).toBeLessThan(payload.length);
    expect(executed[0]?.attributes["gen_ai.tool.call.result"]).toBe(payload);
    expect(hits[0]?.attributes["wastewatch.source_call_id"]).toBe("c1");
    expect(hits[0]?.attributes["gen_ai.tool.call.result"]).toBe(reference);
    expect(inputMessages.filter(({ content }) => content.includes(JSON.stringify(payload)))).toHaveLength(1);
    expect(inputMessages.at(-1)?.content).toBe(
      JSON.stringify({ results: [{ id: "c2", text: reference, error: null }] }),
    );
    expect(audit(items).measured).toMatchObject({ cacheHits: 1, estWastedTokens: estimateTokens(payload) });
  });
});

test.each([
  { policy: HARDENED, turns: 2, toolAttempts: 2 },
  { policy: NAIVE, turns: 5, toolAttempts: 5 },
])(
  "$policy.mode returns a partial answer after $turns identical tool failures",
  async ({ policy, turns, toolAttempts }) => {
    const fault = SECOND.faults.rateLimit;
    if (fault === null) throw new Error("a rate-limit fixture is required");
    const calls = Array.from({ length: turns }, (_, index) => ({
      id: `c${index + 1}`,
      tool: fault.tool,
      args: fault.args,
    }));
    await withLedger(async (runId) => {
      initSentry({ runId, environment: "test", release: "test" });
      const input = {
        ...state(policy, runId).input,
        fixture: { ...SECOND, faults: { ...SECOND.faults, rateLimit: { ...fault, calls: turns * toolAttempts } } },
        signal: AbortSignal.timeout(4000),
      };
      const scripted = scriptedReplies([
        ...calls.map((call) => JSON.stringify({ action: "tools", calls: [call] })),
        '{"action":"final","answer":"done"}',
      ]);
      const outcome = await runAgent(input, policy, scripted);
      await Sentry.flush(5000);
      expect(outcome).toMatchObject({ stop: "loop", turns, answer: "Run stopped before a final answer (loop)." });
      const items = await readLedger(runId);
      const agent = items.find(({ op }) => op === "gen_ai.invoke_agent");
      expect(agent?.attributes).toMatchObject({
        "wastewatch.stop_reason": "loop",
        "wastewatch.failure_count": turns,
      });
      expect(items.filter(({ op }) => op === "gen_ai.chat")).toHaveLength(turns);
      const attempts = items.filter(({ op }) => op === "gen_ai.execute_tool");
      expect(attempts.map(({ attributes }) => attributes["wastewatch.call_id"])).toEqual(
        calls.flatMap(({ id }) => Array<string>(toolAttempts).fill(id)),
      );
      for (const { attributes, status } of attempts) {
        expect(status).toBe("error");
        expect(attributes).toMatchObject({
          "gen_ai.tool.name": fault.tool,
          "gen_ai.tool.call.arguments": JSON.stringify(fault.args),
          "error.type": "429",
        });
      }
    });
  },
);

test.each([
  { reason: "turns", limits: { maxTurns: 1 } },
  { reason: "input_tokens", limits: { maxInputTokens: 99 } },
])("the $reason budget stops the agent after one model call", async ({ reason, limits }) => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    const policy = { ...HARDENED, ...limits };
    const scripted = scriptedReplies([
      '{"action":"tools","calls":[{"id":"c1","tool":"fetch_runbook","args":{"service":"api"}}]}',
      '{"action":"final","answer":"done"}',
    ]);
    const outcome = await runAgent(state(policy, runId).input, policy, scripted);
    await Sentry.flush(5000);
    expect(outcome).toMatchObject({ stop: "budget", turns: 1 });
    const items = await readLedger(runId);
    const agent = items.find(({ op }) => op === "gen_ai.invoke_agent");
    expect(agent?.attributes).toMatchObject({
      "wastewatch.stop_reason": "budget",
      "wastewatch.budget_exceeded": reason,
    });
    const chats = items.filter(({ op }) => op === "gen_ai.chat");
    expect(chats).toHaveLength(1);
    expect(chats[0]?.attributes["gen_ai.usage.input_tokens"]).toBe(100);
  });
});

test.each([
  { policy: HARDENED, failures: 1, errors: ["429", undefined] },
  { policy: HARDENED, failures: 4, errors: ["429", "429"] },
  { policy: NAIVE, failures: 4, errors: ["429", "429", "429", "429", undefined] },
])("$policy.mode retries tool 429s with $failures injected failures", async ({ policy, failures, errors }) => {
  const fault = SECOND.faults.rateLimit;
  if (fault === null) throw new Error("a rate-limit fixture is required");
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    const input = {
      ...state(policy, runId).input,
      fixture: { ...SECOND, faults: { ...SECOND.faults, rateLimit: { ...fault, calls: failures } } },
    };
    await runAgent(
      input,
      policy,
      scriptedReplies([
        JSON.stringify({ action: "tools", calls: [{ id: "rate-limited", tool: fault.tool, args: fault.args }] }),
        '{"action":"final","answer":"done"}',
      ]),
    );
    await Sentry.flush(5000);
    const attempts = (await readLedger(runId)).filter((item) => item.op === "gen_ai.execute_tool");
    expect(attempts.map(({ attributes }) => attributes["error.type"])).toEqual([...errors]);
    expect(attempts.map(({ attributes }) => attributes["wastewatch.attempt"])).toEqual(
      errors.map((_, index) => index + 1),
    );
    const [first, second] = attempts;
    if (policy === HARDENED && first && second) {
      expect(second.start_timestamp - first.end_timestamp).toBeGreaterThanOrEqual(0.45);
    }
  });
});

test("checkout-429 recovery delivers its first successful result without estimated waste", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    await runAgent(
      { ...state(HARDENED, runId).input, fixture: SECOND, signal: AbortSignal.timeout(4000) },
      HARDENED,
      scriptedReplies([
        '{"action":"tools","calls":[{"id":"c1","tool":"search_logs","args":{"service":"payment","query":"429"}}]}',
        '{"action":"tools","calls":[{"id":"c2","tool":"search_logs","args":{"service":"payment","query":"429"}}]}',
        '{"action":"final","answer":"done"}',
      ]),
    );
    await Sentry.flush(5000);
    const items = await readLedger(runId);
    const attempts = items.filter(({ op }) => op === "gen_ai.execute_tool");
    expect(attempts.map(({ attributes }) => [attributes["wastewatch.call_id"], attributes["error.type"]])).toEqual([
      ["c1", "429"],
      ["c1", "429"],
      ["c2", "429"],
      ["c2", undefined],
    ]);
    const deliveries = items.filter(
      ({ op, attributes }) =>
        op === "gen_ai.chat" &&
        String(attributes["gen_ai.input.messages"]).includes('"type":"tool_call_response","id":"c2"'),
    );
    expect(deliveries.map(({ attributes }) => attributes["wastewatch.turn"])).toEqual([3]);
    expect(duplicateToolCalls(items)).toHaveLength(0);
    expect(audit(items).measured.estWastedTokens).toBe(0);
  });
});

test.each([HARDENED, NAIVE])(
  "$mode rejects an injected malformed sibling before executing the batch",
  async (policy) => {
    const fault = SECOND.faults.malformed;
    if (fault === null) throw new Error("a malformed-arguments fixture is required");
    await withLedger(async (runId) => {
      initSentry({ runId, environment: "test", release: "test" });
      const scripted = scriptedReplies([
        JSON.stringify({
          action: "tools",
          calls: [
            { id: "c1", tool: "post_timeline", args: { service: "checkout", note: "should never be posted" } },
            { id: "c2", tool: fault.tool, args: fault.args },
          ],
        }),
        '{"action":"final","answer":"done"}',
      ]);
      let inputMessages: Request["messages"] = [];
      await runAgent({ ...state(policy, runId).input, fixture: SECOND }, policy, {
        chat(request) {
          inputMessages = [...request.messages];
          return scripted.chat(request);
        },
      });
      await Sentry.flush(5000);
      const items = await readLedger(runId);
      const rejected = items.filter((item) => item.op === "gen_ai.execute_tool");
      const repair = policy === HARDENED;
      expect(rejected).toHaveLength(repair ? 1 : 5);
      for (const { attributes } of rejected) {
        expect(attributes).toMatchObject({
          "wastewatch.call_id": "c2",
          "wastewatch.rejected": true,
          "error.type": "invalid_tool_args",
        });
        expect(attributes["wastewatch.repair_instruction"]).toBe(repair ? true : undefined);
      }
      const results = inputMessages.at(repair ? -2 : -1);
      expect(results?.role).toBe("user");
      expect(results?.content).toContain('"id":"c2"');
      if (repair) {
        const instruction = inputMessages.at(-1);
        expect(instruction?.role).toBe("user");
        expect(instruction?.content).toContain('call "c2"');
        expect(instruction?.content).toContain("Return one corrected JSON object using the listed tool schemas");
      } else {
        expect(inputMessages.some(({ content }) => content.includes("Return one corrected JSON object"))).toBe(false);
      }
    });
  },
);

test("endpoint retries each get a chat span in the same turn", async () => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    const input = { ...state(HARDENED, runId).input, signal: AbortSignal.timeout(10_000) };
    const scripted = scriptedReplies(['{"action":"final","answer":"done"}']);
    let calls = 0;
    const outcome = await runAgent(input, HARDENED, {
      chat(request) {
        calls += 1;
        if (calls <= 2) throw new ModelError("http", "endpoint failed", 500);
        return scripted.chat(request);
      },
    });
    await Sentry.flush(5000);
    expect(outcome).toMatchObject({ stop: "final", turns: 1, retries: 2 });
    const chats = (await readLedger(runId)).filter((item) => item.op === "gen_ai.chat");
    expect(chats.map(({ attributes }) => attributes["wastewatch.attempt"])).toEqual([1, 2, 3]);
    expect(chats.map(({ attributes }) => attributes["wastewatch.turn"])).toEqual([1, 1, 1]);
    for (const { attributes } of chats.slice(0, 2)) {
      expect(attributes["error.type"]).toBe("500");
      expect(attributes["wastewatch.coverage_missing"]).toBe("response,usage,price");
      expect(attributes["gen_ai.usage.input_tokens"]).toBeUndefined();
      expect(attributes["gen_ai.usage.output_tokens"]).toBeUndefined();
    }
    expect(chats.at(-1)?.attributes["gen_ai.usage.input_tokens"]).toBe(100);
  });
});

test.each([
  ["https://api.groq.com/openai/v1", "groq"],
  ["https://generativelanguage.googleapis.com/v1beta/openai", "google"],
  ["https://text.pollinations.ai/openai", "pollinations"],
  ["http://127.0.0.1:1", "127.0.0.1"],
])("span contract for %s", async (baseUrl, provider) => {
  await withLedger(async (runId) => {
    initSentry({ runId, environment: "test", release: "test" });
    setRunContext(runId);
    const stateValue = state(HARDENED, runId);
    const call: Call = { id: "c1", tool: "search_logs", args: { service: "api", query: "pool" } };
    const request: Request = {
      baseUrl,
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
          model: "resolved-model",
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
    expect(chat?.attributes["gen_ai.provider.name"]).toBe(provider);
    expect(chat?.attributes["gen_ai.response.model"]).toBe("resolved-model");
    expect(chat?.attributes["gen_ai.usage.input_tokens"]).toBe(40);
    expect(chat?.attributes["gen_ai.usage.output_tokens"]).toBe(8);
    expect(chat?.attributes["gen_ai.conversation.id"]).toBe(runId);
    expect(chat?.attributes["gen_ai.system_instructions"]).toBe("system instructions");
    expect(String(chat?.attributes["gen_ai.input.messages"])).toContain("triage");
    expect(String(chat?.attributes["gen_ai.tool.definitions"])).toContain("search_logs");
    expect(tool?.attributes["gen_ai.tool.name"]).toBe("search_logs");
    expect(tool?.attributes["wastewatch.read_only"]).toBe(true);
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
