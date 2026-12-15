import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Fixture } from "../fixtures/index.ts";
import type { Request } from "../model/client.ts";

export const ToolName = z.enum(["search_logs", "service_health", "fetch_runbook", "post_timeline"]);
export type Tool = z.infer<typeof ToolName>;

const Text = z.string().refine((value) => value.trim().length > 0, "Required nonblank text");
const ServiceInput = z.strictObject({ service: Text });
const inputs = {
  search_logs: ServiceInput.extend({ query: Text }),
  service_health: ServiceInput,
  fetch_runbook: ServiceInput,
  post_timeline: ServiceInput.extend({ note: Text }),
};

export type Args = { [K in Tool]: z.infer<(typeof inputs)[K]> };
export type Call = { id: string; tool: Tool; args: unknown };
export type ValidCall = { [K in Tool]: { id: string; tool: K; args: Args[K] } }[Tool];
export type ToolResult = { id: string; text: string; error: string | null };
export type Mode = "v0-naive" | "v1-hardened";
export type ModePolicy = {
  mode: Mode;
  cache: boolean;
  invalidArgs: "repeat" | "repair";
  stopAtSameFailure: 5 | 2;
  independentCalls: "serial" | "parallel";
  maxTurns: 8 | null;
  maxInputTokens: 60000 | null;
  retries429: 5 | 1;
  delayMs429: 0 | 500;
  exhausted429: "error" | "cache-or-summary";
};

export type Input = { runId: string; fixture: Fixture; request: Request; signal: AbortSignal };
export type State = {
  input: Input;
  policy: ModePolicy;
  turn: number;
  inputTokens: number;
  cache: Map<string, Promise<ToolResult>>;
  failures: Map<string, number>;
  remaining429: number;
  malformedInjected: boolean;
  timeline: string[];
};

export type ToolSpec<K extends Tool> = {
  name: K;
  description: string;
  input: z.ZodType<Args[K]>;
  execute(args: Args[K], state: State): Promise<string>;
};

export class ToolError extends Error {
  override name = "ToolError";
  readonly kind: "invalid_tool_args" | "429";

  constructor(kind: ToolError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

export function injectMalformedArgs(call: Call, state: State): Call {
  const fault = state.input.fixture.faults.malformed;
  if (!state.malformedInjected && fault?.tool === call.tool && isDeepStrictEqual(fault.args, call.args)) {
    state.malformedInjected = true;
    return { ...call, args: fault.replaceArgs };
  }
  return call;
}

function toolSpec<K extends Tool>(
  name: K,
  description: string,
  input: z.ZodType<Args[K]>,
  run: (args: Args[K], state: State) => string,
): ToolSpec<K> {
  return {
    name,
    description,
    input,
    execute(args, state) {
      const fixture = state.input.fixture;
      const parsed = input.safeParse(args);
      if (!parsed.success || !fixture.services.includes(parsed.data.service)) {
        return Promise.reject(new ToolError("invalid_tool_args", "Invalid tool arguments or unknown service"));
      }
      const fault = fixture.faults.rateLimit;
      if (state.remaining429 > 0 && fault?.tool === name && isDeepStrictEqual(fault.args, parsed.data)) {
        state.remaining429 -= 1;
        return Promise.reject(new ToolError("429", "Fixture tool rate limit"));
      }
      return Promise.resolve(run(parsed.data, state));
    },
  };
}

export const tools: { [K in Tool]: ToolSpec<K> } = {
  search_logs: toolSpec(
    "search_logs",
    "Find incident log lines for a service containing the query, ignoring case.",
    inputs.search_logs,
    ({ service, query }, { input }) => {
      const needle = query.toLowerCase();
      return input.fixture.logs
        .filter((log) => log.service === service && log.line.toLowerCase().includes(needle))
        .map((log) => `${log.timestamp} ${log.line}`)
        .join("\n");
    },
  ),
  service_health: toolSpec(
    "service_health",
    "Read the current status and health observation for a service.",
    inputs.service_health,
    ({ service }, { input }) => {
      const health = input.fixture.health[service];
      if (health === undefined) throw new Error("Missing service health");
      return JSON.stringify(health);
    },
  ),
  fetch_runbook: toolSpec(
    "fetch_runbook",
    "Read the full operational runbook for a service.",
    inputs.fetch_runbook,
    ({ service }, { input }) => {
      const runbook = input.fixture.runbooks[service];
      if (runbook === undefined) throw new Error("Missing service runbook");
      return runbook;
    },
  ),
  post_timeline: toolSpec(
    "post_timeline",
    "Record an incident note in the run timeline.",
    inputs.post_timeline,
    ({ service, note }, { timeline }) => {
      timeline.push(`${service}: ${note}`);
      return "ok";
    },
  ),
};

/** Validate arguments without narrowing the caller into the per-tool union. */
export function validateCall(call: Call): { ok: true } | { ok: false; detail: string } {
  const spec = tools[call.tool];
  const parsed = spec.input.safeParse(call.args);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, detail: `invalid arguments at ${issue?.path.join(".") ?? "args"}` };
  }
  return { ok: true };
}

/** Execute one call, so callers never handle the per-tool argument union. */
export async function runTool(call: Call, state: State): Promise<string> {
  switch (call.tool) {
    case "search_logs": {
      const parsed = tools.search_logs.input.safeParse(call.args);
      if (!parsed.success) throw new ToolError("invalid_tool_args", "Invalid tool arguments");
      return tools.search_logs.execute(parsed.data, state);
    }
    case "service_health": {
      const parsed = tools.service_health.input.safeParse(call.args);
      if (!parsed.success) throw new ToolError("invalid_tool_args", "Invalid tool arguments");
      return tools.service_health.execute(parsed.data, state);
    }
    case "fetch_runbook": {
      const parsed = tools.fetch_runbook.input.safeParse(call.args);
      if (!parsed.success) throw new ToolError("invalid_tool_args", "Invalid tool arguments");
      return tools.fetch_runbook.execute(parsed.data, state);
    }
    case "post_timeline": {
      const parsed = tools.post_timeline.input.safeParse(call.args);
      if (!parsed.success) throw new ToolError("invalid_tool_args", "Invalid tool arguments");
      return tools.post_timeline.execute(parsed.data, state);
    }
  }
  throw new ToolError("invalid_tool_args", "Unknown tool");
}
