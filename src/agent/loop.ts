import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Fixture } from "../fixtures/index.ts";
import { chatComplete, ModelError, type Message, type Reply, type Request } from "../model/client.ts";
import { withAgentSpan, withChatSpan, withToolSpan } from "../telemetry/spans.ts";
import {
  injectMalformedArgs,
  runTool,
  type Tool,
  validateCall,
  ToolError,
  tools,
  ToolName,
  type Call,
  type Input,
  type ModePolicy,
  type State,
  type ToolResult,
  type ValidCall,
} from "./tools.ts";

export type Action = { action: "tools"; calls: ValidCall[] };
export type Final = { action: "final"; answer: string };
export type Diagnostic = "invalid_json" | "missing_action" | "unknown_tool" | "invalid_args";
export type Problem = { error: Diagnostic; index: number | null; detail: string };
export type Parsed = Action | Final | Problem;
export type Stop = "final" | "budget" | "loop" | "protocol";
export type Outcome = { answer: string; stop: Stop; turns: number; retries: number };
export type Deps = { chat: typeof chatComplete };

const RawCall = z.object({ id: z.string().optional(), tool: z.string(), args: z.unknown() });
const RawBatch = z.object({ action: z.literal("tools"), calls: z.array(RawCall) });
const RawFinal = z.object({ action: z.literal("final"), answer: z.unknown() });

type ObjectResult = { ok: true; value: Record<string, unknown> } | { ok: false; problem: Problem };

function parseJsonObject(text: string): ObjectResult {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?/u, "")
    .replace(/```$/u, "")
    .trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return { ok: false, problem: { error: "invalid_json", index: null, detail: "No JSON object found" } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch (error) {
    const detailText = error instanceof Error ? error.message : "Unparsable JSON";
    return { ok: false, problem: { error: "invalid_json", index: null, detail: detailText } };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, problem: { error: "missing_action", index: null, detail: "Top-level value is not an object" } };
  }
  const record = z.record(z.string(), z.unknown()).safeParse(parsed);
  if (!record.success) {
    return { ok: false, problem: { error: "missing_action", index: null, detail: "Top-level value is not an object" } };
  }
  return { ok: true, value: record.data };
}

/**
 * Parse one model turn. The whole batch is validated before any tool runs, so one bad call
 * never leaves half a turn executed.
 */
export function parseTurn(text: string, fixture: Fixture): Parsed {
  const object = parseJsonObject(text);
  return object.ok ? validate(object.value, fixture) : object.problem;
}

function validate(object: Record<string, unknown>, fixture: Fixture): Parsed {
  const final = RawFinal.safeParse(object);
  if (final.success) {
    const answer = final.data.answer;
    if (typeof answer !== "string" || answer.trim().length === 0) {
      return { error: "invalid_args", index: null, detail: "final.answer must be nonblank text" };
    }
    return { action: "final", answer };
  }

  const batch = RawBatch.safeParse(object);
  if (!batch.success) {
    if (object["action"] === undefined) return { error: "missing_action", index: null, detail: "Missing action" };
    return { error: "missing_action", index: null, detail: "Unsupported action" };
  }
  if (batch.data.calls.length === 0) {
    return { error: "invalid_args", index: null, detail: "calls must not be empty" };
  }

  const ids = new Set<string>();
  const calls: ValidCall[] = [];
  for (const [index, raw] of batch.data.calls.entries()) {
    const name = ToolName.safeParse(raw.tool);
    if (!name.success) return { error: "unknown_tool", index, detail: `Unknown tool ${raw.tool}` };
    const id = raw.id?.trim() ?? "";
    if (id.length === 0) return { error: "invalid_args", index, detail: "calls[].id must be nonblank" };
    if (ids.has(id)) return { error: "invalid_args", index, detail: `Duplicate call id ${id}` };
    ids.add(id);
    const spec = tools[name.data];
    const parsed = spec.input.safeParse(raw.args);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join(".") ?? "args";
      return { error: "invalid_args", index, detail: `${name.data} arguments invalid at ${path}` };
    }
    if (!fixture.services.includes(parsed.data.service)) {
      return { error: "invalid_args", index, detail: `Unknown service ${parsed.data.service}` };
    }
    const valid = toValidCall(id, name.data, parsed.data);
    if (valid === null) return { error: "invalid_args", index, detail: `Invalid arguments for ${name.data}` };
    calls.push(valid);
  }
  return { action: "tools", calls };
}

/** Build a typed call per tool, so no assertion is needed to reach the union. */
function toValidCall(id: string, tool: Tool, args: unknown): ValidCall | null {
  switch (tool) {
    case "search_logs": {
      const parsed = tools.search_logs.input.safeParse(args);
      return parsed.success ? { id, tool, args: parsed.data } : null;
    }
    case "service_health": {
      const parsed = tools.service_health.input.safeParse(args);
      return parsed.success ? { id, tool, args: parsed.data } : null;
    }
    case "fetch_runbook": {
      const parsed = tools.fetch_runbook.input.safeParse(args);
      return parsed.success ? { id, tool, args: parsed.data } : null;
    }
    case "post_timeline": {
      const parsed = tools.post_timeline.input.safeParse(args);
      return parsed.success ? { id, tool, args: parsed.data } : null;
    }
  }
  return null;
}

function toolCatalogue(fixture: Fixture): string {
  return Object.values(tools)
    .map(({ name, description, input }) => {
      const schema = JSON.stringify(z.toJSONSchema(input, { io: "input" }));
      return `- ${name}: ${description}\n  arguments: ${schema}`;
    })
    .join("\n")
    .concat(`\nServices in this incident: ${fixture.services.join(", ")}`);
}

export function systemPrompt(fixture: Fixture): string {
  return [
    "You are WasteWatch, an on-call triage agent. Work out the incident from tool output only.",
    "Reply with exactly one JSON object per turn and nothing else.",
    'To run tools: {"action":"tools","calls":[{"id":"c1","tool":"<name>","args":{...}}]}',
    'To answer: {"action":"final","answer":"<short triage answer with the evidence you used>"}',
    "Use one call per turn; give every call a unique id.",
    "Tool catalogue:",
    toolCatalogue(fixture),
  ].join("\n");
}

/** A stable key for one tool call, so identical calls can be found again within a run. */
export function callKey(tool: string, args: unknown): string {
  const parsedArgs = z.record(z.string(), z.unknown()).safeParse(args);
  const record = parsedArgs.success ? parsedArgs.data : {};
  const sorted = Object.fromEntries(Object.entries(record).toSorted(([left], [right]) => left.localeCompare(right)));
  return `${tool}|${JSON.stringify(sorted)}`;
}

function initialState(input: Input, policy: ModePolicy): State {
  return {
    input,
    policy,
    turn: 0,
    inputTokens: 0,
    cache: new Map<string, Promise<ToolResult>>(),
    failures: new Map<string, number>(),
    remaining429: input.fixture.faults.rateLimit?.calls ?? 0,
    malformedInjected: false,
    timeline: [],
  };
}

type Executed = { result: ToolResult; failureKey: string | null };

async function executeOnce(state: State, call: Call, attempt: number, index: number): Promise<ToolResult> {
  return withToolSpan(
    state,
    call,
    async () => {
      const text = await runTool(call, state);
      return { id: call.id, text, error: null };
    },
    { attempt, callIndex: index },
  );
}

async function rejectCall(state: State, call: Call, index: number, detail: string): Promise<Executed> {
  const repair = state.policy.invalidArgs === "repair";
  const attempts = repair ? 1 : state.policy.stopAtSameFailure;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    await withToolSpan(
      state,
      call,
      async (span) => {
        span.setAttribute("wastewatch.rejected", true);
        if (repair) span.setAttribute("wastewatch.repair_instruction", true);
        throw new ToolError("invalid_tool_args", detail);
      },
      { attempt, callIndex: index },
    ).catch(() => undefined);
  }
  return {
    result: { id: call.id, text: `Tool ${call.tool} failed: ${detail}`, error: "invalid_tool_args" },
    failureKey: `${callKey(call.tool, call.args)}|invalid_tool_args`,
  };
}

async function runCall(state: State, call: Call, index: number): Promise<Executed> {
  const policy = state.policy;
  const key = callKey(call.tool, call.args);

  const readOnly = call.tool !== "post_timeline";
  if (policy.cache && readOnly) {
    const inFlight = state.cache.get(key);
    if (inFlight !== undefined) {
      const cached = await inFlight.catch(() => null);
      if (cached !== null) {
        const reference: ToolResult = {
          id: call.id,
          text: `cached: same result as call ${cached.id} (${cached.text.length} chars)`,
          error: cached.error,
        };
        await withToolSpan(
          state,
          call,
          async (span) => {
            span.setAttribute("wastewatch.cache_hit", true);
            span.setAttribute("wastewatch.source_call_id", cached.id);
            return reference;
          },
          { callIndex: index },
        );
        return { result: reference, failureKey: null };
      }
    }
  }

  const attempts = Math.max(policy.retries429, 1);
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const promise = executeOnce(state, call, attempt, index);
      if (policy.cache && readOnly) state.cache.set(key, promise);
      const result = await promise;
      if (policy.cache && readOnly) state.cache.set(key, Promise.resolve(result));
      return { result, failureKey: null };
    } catch (error) {
      lastError = error;
      const retryable = error instanceof ToolError && error.kind === "429";
      if (!retryable || attempt === attempts) break;
      if (policy.delayMs429 > 0) {
        await delay(policy.delayMs429, undefined, { signal: state.input.signal }).catch((abort: unknown) => {
          state.cache.delete(key);
          throw abort;
        });
      }
    }
  }

  if (policy.cache) state.cache.delete(key);
  const kind = lastError instanceof ToolError ? lastError.kind : lastError instanceof Error ? lastError.name : "Error";
  return {
    result: { id: call.id, text: `Tool ${call.tool} failed: ${kind}`, error: kind },
    failureKey: `${key}|${kind}`,
  };
}

function partialAnswer(messages: readonly Message[], stop: Stop): string {
  const lastAssistant = [...messages].toReversed().find(({ role }) => role === "assistant");
  const body = lastAssistant?.content.trim() ?? "";
  return body.length > 0 && !body.startsWith("{") ? body : `Run stopped before a final answer (${stop}).`;
}

function repairMessage(problem: Problem, callId?: string): string {
  const where =
    callId !== undefined
      ? `call ${JSON.stringify(callId)}`
      : problem.index === null
        ? "the message"
        : `calls[${problem.index}]`;
  const alternative = callId === undefined ? " or a final answer" : "";
  return (
    `Your response failed validation (${problem.error} at ${where}: ${problem.detail}). ` +
    `Return one corrected JSON object using the listed tool schemas${alternative}. ` +
    "Do not include Markdown or commentary."
  );
}

/**
 * Tools run as siblings of the model attempt spans.
 */
export async function runAgent(
  input: Input,
  policy: ModePolicy,
  deps: Deps = { chat: chatComplete },
): Promise<Outcome> {
  const state = initialState(input, policy);
  let retries = 0;
  const messages: Message[] = [
    { role: "system", content: systemPrompt(input.fixture) },
    { role: "user", content: input.fixture.prompt },
  ];

  return withAgentSpan(state, async (root) => {
    const finish = (outcome: Omit<Outcome, "retries">, extra: Record<string, string | number> = {}): Outcome => {
      root.setAttributes({ "wastewatch.stop_reason": outcome.stop, "wastewatch.turns": outcome.turns, ...extra });
      return { ...outcome, retries };
    };

    for (;;) {
      input.signal.throwIfAborted();
      if (policy.maxTurns !== null && state.turn >= policy.maxTurns) {
        return finish(
          { answer: partialAnswer(messages, "budget"), stop: "budget", turns: state.turn },
          {
            "wastewatch.budget_exceeded": "turns",
          },
        );
      }
      state.turn += 1;

      const request: Request = {
        baseUrl: input.request.baseUrl,
        model: input.request.model,
        temperature: input.request.temperature,
        messages,
      };
      let reply: Reply;
      for (let attempt = 1; ; attempt += 1) {
        try {
          reply = await withChatSpan(state, request, () => deps.chat(request, input.signal), attempt);
          break;
        } catch (error) {
          const retryable =
            error instanceof ModelError &&
            (error.kind === "network" ||
              (error.kind === "http" && (error.status === 402 || error.status === 429 || (error.status ?? 0) >= 500)));
          if (!retryable || attempt === 3 || input.signal.aborted) throw error;
          await delay(1000 * attempt, undefined, { signal: input.signal });
          retries += 1;
        }
      }
      messages.push({ role: "assistant", content: reply.text });
      if (reply.usage !== null) {
        state.inputTokens += reply.usage.input;
        if (policy.maxInputTokens !== null && state.inputTokens > policy.maxInputTokens) {
          return finish(
            { answer: partialAnswer(messages, "budget"), stop: "budget", turns: state.turn },
            {
              "wastewatch.budget_exceeded": "input_tokens",
            },
          );
        }
      }

      const parsed = parseTurn(reply.text, input.fixture);
      if ("error" in parsed) {
        if (parsed.error === "invalid_json" || parsed.error === "missing_action") {
          if (policy.invalidArgs === "repeat") {
            return finish({ answer: partialAnswer(messages, "protocol"), stop: "protocol", turns: state.turn });
          }
        }
        messages.push({ role: "user", content: repairMessage(parsed) });
        continue;
      }
      if (parsed.action === "final") {
        return finish({ answer: parsed.answer, stop: "final", turns: state.turn });
      }

      const calls = parsed.calls.map((call) => injectMalformedArgs(call, state));
      const rejected = calls
        .map((call, index) => {
          const validation = validateCall(call);
          return validation.ok ? null : { call, index, detail: validation.detail };
        })
        .find((entry) => entry !== null);
      const executed: Executed[] = [];
      if (rejected !== undefined) {
        executed.push(await rejectCall(state, rejected.call, rejected.index, rejected.detail));
      } else if (policy.independentCalls === "parallel") {
        executed.push(...(await Promise.all(calls.map((call, index) => runCall(state, call, index)))));
      } else {
        for (const [index, call] of calls.entries()) {
          executed.push(await runCall(state, call, index));
        }
      }

      messages.push({
        role: "user",
        content: JSON.stringify({
          results: executed.map(({ result }) => ({ id: result.id, text: result.text, error: result.error })),
        }),
      });
      if (rejected !== undefined && policy.invalidArgs === "repair") {
        const { call, index, detail } = rejected;
        messages.push({ role: "user", content: repairMessage({ error: "invalid_args", index, detail }, call.id) });
      }

      let repeated = 0;
      for (const { failureKey } of executed) {
        if (failureKey === null) continue;
        const count = (state.failures.get(failureKey) ?? 0) + 1;
        state.failures.set(failureKey, count);
        repeated = Math.max(repeated, count);
      }
      if (repeated >= policy.stopAtSameFailure) {
        return finish(
          { answer: partialAnswer(messages, "loop"), stop: "loop", turns: state.turn },
          {
            "wastewatch.failure_count": repeated,
          },
        );
      }
    }
  });
}
