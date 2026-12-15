import * as Sentry from "@sentry/bun";
import { z } from "zod";
import { ToolError, tools, type Call, type State, type ToolResult } from "../agent/tools.ts";
import { ModelError, type Message, type Reply, type Request } from "../model/client.ts";
import { costUsd, priceFor } from "./cost.ts";

type AgentOutcome = { answer: string; stop: string };
type Work<T> = (span: Sentry.Span) => Promise<T>;

const AGENT = "wastewatch";
const providers = new Map([
  ["api.groq.com", "groq"],
  ["generativelanguage.googleapis.com", "google"],
  ["text.pollinations.ai", "pollinations"],
]);
const toolDefinitions = JSON.stringify(
  Object.values(tools).map(({ name, description, input }) => ({
    name,
    description,
    parameters: z.toJSONSchema(input, { io: "input" }),
  })),
);
const Calls = z.object({
  action: z.literal("tools"),
  calls: z.array(z.object({ id: z.string(), tool: z.string(), args: z.json() })),
});
const Results = z.object({
  results: z.array(z.object({ id: z.string(), text: z.string(), error: z.string().nullable() })),
});

function serializeMessages(messages: readonly Message[]): string {
  const names = new Map<string, string>();
  return JSON.stringify(
    messages.map(({ role, content }) => {
      const text = { role, parts: [{ type: "text", content }] };
      if (!content.trimStart().startsWith("{")) return text;
      let data: unknown;
      try {
        data = JSON.parse(content);
      } catch {
        return text;
      }
      if (role === "assistant") {
        const calls = Calls.safeParse(data);
        if (calls.success) {
          return {
            role,
            parts: calls.data.calls.map(({ id, tool, args }) => {
              names.set(id, tool);
              return { type: "tool_call", id, name: tool, arguments: args, content: args };
            }),
          };
        }
      }
      if (role === "user") {
        const results = Results.safeParse(data);
        if (results.success) {
          return {
            role: "tool",
            parts: results.data.results.map(({ id, text: resultText, error }) => ({
              type: "tool_call_response",
              id,
              name: names.get(id),
              content: resultText,
              ...(error === null ? {} : { error }),
            })),
          };
        }
      }
      return text;
    }),
  );
}

function spanAttributes(state: State, operation: string) {
  return {
    "gen_ai.operation.name": operation,
    "gen_ai.conversation.id": state.input.runId,
    "wastewatch.run_id": state.input.runId,
    "wastewatch.mode": state.policy.mode,
  };
}

function fail(span: Sentry.Span, errorType: string): void {
  span.setStatus({ code: 2, message: errorType });
  span.setAttribute("error.type", errorType);
}

export function setRunContext(conversationId: string): void {
  Sentry.setConversationId(conversationId);
  Sentry.setUser({ id: "wastewatch-bench" });
}

export function withAgentSpan<T extends AgentOutcome>(state: State, work: Work<T>): Promise<T> {
  return Sentry.withIsolationScope(() => {
    setRunContext(state.input.runId);
    return Sentry.startSpan(
      {
        name: `invoke_agent ${AGENT}`,
        op: "gen_ai.invoke_agent",
        attributes: {
          ...spanAttributes(state, "invoke_agent"),
          "gen_ai.agent.name": AGENT,
          "gen_ai.input.messages": serializeMessages([{ role: "user", content: state.input.fixture.prompt }]),
        },
      },
      async (span) => {
        try {
          const outcome = await work(span);
          span.setAttribute(
            "gen_ai.output.messages",
            serializeMessages([{ role: "assistant", content: outcome.answer }]),
          );
          return outcome;
        } catch (error) {
          fail(span, error instanceof Error ? error.name : "Error");
          throw error;
        }
      },
    );
  });
}

export function withChatSpan(state: State, request: Request, work: Work<Reply>, attempt = 1): Promise<Reply> {
  const host = URL.parse(request.baseUrl)?.hostname || "unknown";
  return Sentry.startSpan(
    {
      name: `chat ${request.model}`,
      op: "gen_ai.chat",
      attributes: {
        ...spanAttributes(state, "chat"),
        "wastewatch.turn": state.turn,
        "wastewatch.attempt": attempt,
        "gen_ai.provider.name": providers.get(host) ?? host,
        "gen_ai.request.model": request.model,
        "gen_ai.system_instructions": request.messages
          .filter(({ role }) => role === "system")
          .map(({ content }) => content)
          .join("\n"),
        "gen_ai.input.messages": serializeMessages(request.messages.filter(({ role }) => role !== "system")),
        "gen_ai.tool.definitions": toolDefinitions,
      },
    },
    async (span) => {
      let reply: Reply;
      try {
        reply = await work(span);
      } catch (error) {
        const errorType =
          error instanceof ModelError
            ? error.kind === "http" && error.status !== undefined
              ? String(error.status)
              : error.kind
            : error instanceof Error
              ? error.name
              : "Error";
        fail(span, errorType);
        span.setAttribute("wastewatch.coverage_missing", "response,usage,price");
        throw error;
      }

      span.setAttributes({
        "gen_ai.response.model": reply.model,
        "gen_ai.output.messages": serializeMessages([{ role: "assistant", content: reply.text }]),
        "gen_ai.response.finish_reasons": JSON.stringify([reply.finishReason]),
      });
      if (reply.usage === null) {
        span.setAttribute("wastewatch.coverage_missing", "usage,price");
      } else {
        span.setAttributes({
          "gen_ai.usage.input_tokens": reply.usage.input,
          "gen_ai.usage.output_tokens": reply.usage.output,
        });
        const price = priceFor(reply.model);
        const cost = costUsd(reply.model, reply.usage, price);
        if (cost === null) {
          span.setAttribute("wastewatch.coverage_missing", "price");
        } else {
          span.setAttribute("gen_ai.cost.total_tokens", cost);
          if (price?.assumed) span.setAttribute("gen_ai.cost.assumed", true);
        }
      }
      return reply;
    },
  );
}

export function withToolSpan(
  state: State,
  call: Call,
  work: Work<ToolResult>,
  { attempt = 1, callIndex = 0 } = {},
): Promise<ToolResult> {
  return Sentry.startSpan(
    {
      name: `execute_tool ${call.tool}`,
      op: "gen_ai.execute_tool",
      attributes: {
        ...spanAttributes(state, "execute_tool"),
        "wastewatch.turn": state.turn,
        "wastewatch.attempt": attempt,
        "wastewatch.call_id": call.id,
        "wastewatch.call_index": callIndex,
        "wastewatch.read_only": call.tool !== "post_timeline",
        "gen_ai.tool.name": call.tool,
        "gen_ai.tool.call.arguments": JSON.stringify(call.args) ?? "null",
      },
    },
    async (span) => {
      try {
        const result = await work(span);
        span.setAttribute("gen_ai.tool.call.result", result.text);
        if (result.error !== null) fail(span, result.error);
        return result;
      } catch (error) {
        const errorType = error instanceof ToolError ? error.kind : error instanceof Error ? error.name : "Error";
        fail(span, errorType);
        throw error;
      }
    },
  );
}
