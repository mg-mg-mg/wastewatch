import { z } from "zod";
import type { Item } from "../telemetry/ledger.ts";

export type Pattern = "duplicate_tool_call" | "retry_storm" | "context_bloat" | "failed_tool_loop";

export type Finding = {
  pattern: Pattern;
  span_ids: string[];
  tokens_wasted_est: number;
  cost_usd_est: number | null;
  sentence: string;
};

export type AuditInput = {
  items: readonly Item[];
  /** USD per token, used only to convert the token estimate into money. */
  pricePerToken: number | null;
};

const CHARS_PER_TOKEN = 4;

/** Deliberately simple, and labelled as an estimate everywhere it is printed. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function resultText(item: Item): string {
  const value = item.attributes["gen_ai.tool.call.result"] ?? item.attributes["gen_ai.output.messages"] ?? "";
  return typeof value === "string" ? value : "";
}

function number(item: Item, key: string): number | null {
  const value = item.attributes[key];
  return typeof value === "number" ? value : null;
}

function string(item: Item, key: string): string | null {
  const value = item.attributes[key];
  return typeof value === "string" ? value : null;
}

function flag(item: Item, key: string): boolean {
  const value = item.attributes[key];
  return value === true || value === "true";
}

function isTool(item: Item): boolean {
  return item.op === "gen_ai.execute_tool";
}

function isReadOnly(item: Item): boolean {
  const readOnly = item.attributes["wastewatch.read_only"];
  return readOnly === undefined
    ? (string(item, "gen_ai.tool.name") ?? item.name.replace(/^execute_tool /u, "")) !== "post_timeline"
    : readOnly === true;
}

function isChat(item: Item): boolean {
  return item.op === "gen_ai.chat";
}

function failed(item: Item): boolean {
  return string(item, "error.type") !== null || item.status === "error";
}

function byStart(left: Item, right: Item): number {
  return left.start_timestamp - right.start_timestamp;
}

function canonicalArguments(raw: string | null): string {
  if (raw === null) return "";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return raw;
    const sorted = Object.fromEntries(Object.entries(parsed).toSorted(([left], [right]) => left.localeCompare(right)));
    return JSON.stringify(sorted);
  } catch {
    return raw;
  }
}

function toolKey(item: Item): string {
  return `${string(item, "gen_ai.tool.name") ?? item.name}|${canonicalArguments(string(item, "gen_ai.tool.call.arguments"))}`;
}

function money(tokens: number, pricePerToken: number | null): number | null {
  return pricePerToken === null ? null : tokens * pricePerToken;
}

function laterChats(items: readonly Item[], tool: Item): Item[] {
  return items
    .filter(
      (item) =>
        isChat(item) &&
        item.trace_id === tool.trace_id &&
        item.start_timestamp >= tool.end_timestamp &&
        (string(item, "gen_ai.response.model") !== null || string(item, "gen_ai.output.messages") !== null),
    )
    .toSorted(byStart);
}

const ChatMessages = z.array(
  z.object({
    role: z.string(),
    parts: z.array(z.object({ type: z.string(), id: z.string().optional(), content: z.unknown() })),
  }),
);

function resentChats(items: readonly Item[], toolSpan: Item): number {
  const result = resultText(toolSpan);
  if (result.length === 0) return 0;
  const callId = string(toolSpan, "wastewatch.call_id");
  const sourceId = string(toolSpan, "wastewatch.source_call_id");
  const toolTurn = number(toolSpan, "wastewatch.turn");
  if (
    (callId === null || toolTurn === null) &&
    items.some(
      (item) =>
        item !== toolSpan &&
        isTool(item) &&
        item.trace_id === toolSpan.trace_id &&
        (callId === null || string(item, "wastewatch.call_id") === callId) &&
        (toolTurn === null || number(item, "wastewatch.turn") === toolTurn) &&
        (resultText(item) === result || (sourceId !== null && string(item, "wastewatch.source_call_id") === sourceId)),
    )
  ) {
    return 0;
  }
  const matchedTurns = new Set<number | string>();
  for (const chat of laterChats(items, toolSpan)) {
    const turnKey = number(chat, "wastewatch.turn") ?? chat.span_id;
    if (matchedTurns.has(turnKey)) continue;
    const input = string(chat, "gen_ai.input.messages");
    if (input === null) continue;
    let messages: unknown;
    try {
      messages = JSON.parse(input);
    } catch {
      continue;
    }
    const parsed = ChatMessages.safeParse(messages);
    if (!parsed.success) continue;
    // Each assistant reply starts a turn, so reused call IDs still identify distinct results.
    let turn = 0;
    const carriedResult = parsed.data.some(({ role, parts }) => {
      if (role === "assistant") turn += 1;
      return (
        role === "tool" &&
        (toolTurn === null || turn === 0 || turn === toolTurn) &&
        parts.some(
          ({ type, id, content }) =>
            type === "tool_call_response" && (callId === null || id === callId) && content === result,
        )
      );
    });
    if (carriedResult) matchedTurns.add(turnKey);
  }
  return matchedTurns.size;
}

function toolCalls(items: readonly Item[]): Item[][] {
  const calls: Item[][] = [];
  const active = new Map<string, Item[]>();
  for (const item of items.filter(isTool).toSorted(byStart)) {
    const key = JSON.stringify([
      item.trace_id,
      number(item, "wastewatch.turn"),
      string(item, "wastewatch.call_id"),
      toolKey(item),
    ]);
    const attempt = number(item, "wastewatch.attempt") ?? 1;
    const group = attempt > 1 ? active.get(key) : undefined;
    if (group === undefined) {
      const call = [item];
      calls.push(call);
      active.set(key, call);
    } else {
      group.push(item);
    }
  }
  return calls;
}

export function duplicateToolCalls(items: readonly Item[]): Finding[] {
  const seen = new Map<string, Item>();
  const findings: Finding[] = [];
  for (const call of toolCalls(items)) {
    const item = call.at(-1);
    if (item === undefined || !isReadOnly(item) || failed(item) || flag(item, "wastewatch.cache_hit")) continue;
    const key = `${item.trace_id}|${toolKey(item)}`;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, item);
      continue;
    }
    const resent = resentChats(items, item);
    const resultTokens = estimateTokens(resultText(item));
    findings.push({
      pattern: "duplicate_tool_call",
      span_ids: [first.span_id, item.span_id],
      tokens_wasted_est: resultTokens * resent,
      cost_usd_est: null,
      sentence:
        `${string(item, "gen_ai.tool.name") ?? "tool"} was called again with identical arguments. ` +
        (resent === 0
          ? "The repeat cost no model tokens."
          : `Its result of ${resultTokens} estimated tokens appeared in ${resent} later model call(s).`),
    });
  }
  return findings;
}

export function retryStorms(items: readonly Item[]): Finding[] {
  const findings: Finding[] = [];
  const report = (group: Item[]): void => {
    const first = group[0];
    const last = group.at(-1);
    if (first === undefined || last === undefined || group.length < 2) return;
    const elapsedMs = Math.round((last.end_timestamp - first.start_timestamp) * 1000);
    findings.push({
      pattern: "retry_storm",
      span_ids: group.map((item) => item.span_id),
      tokens_wasted_est: 0,
      cost_usd_est: null,
      sentence:
        `${string(first, "gen_ai.tool.name") ?? "tool"} had ${group.length} consecutive failed attempts ` +
        `during retries, adding ${elapsedMs} ms of wall time.`,
    });
  };
  for (const call of toolCalls(items)) {
    let group: Item[] = [];
    let previous = 0;
    for (const item of call) {
      const attempt = number(item, "wastewatch.attempt") ?? 1;
      const failedRetry = attempt >= 2 && string(item, "error.type") !== null;
      if (!failedRetry || attempt !== previous + 1) {
        report(group);
        group = [];
      }
      if (failedRetry) group.push(item);
      previous = attempt;
    }
    report(group);
  }
  return findings;
}

export function contextBloat(items: readonly Item[], share = 0.4, duplicates = duplicateToolCalls(items)): Finding[] {
  const findings: Finding[] = [];
  const claimed = new Set(duplicates.map(({ span_ids }) => span_ids[1]));
  for (const call of toolCalls(items)) {
    const item = call.at(-1);
    if (item === undefined || !isReadOnly(item) || claimed.has(item.span_id)) continue;
    const resultTokens = estimateTokens(resultText(item));
    if (resultTokens === 0) continue;
    const followUp = laterChats(items, item)[0];
    if (followUp === undefined) continue;
    const inputTokens = number(followUp, "gen_ai.usage.input_tokens");
    if (inputTokens === null || inputTokens === 0) continue;
    if (resultTokens / inputTokens < share) continue;
    const resent = resentChats(items, item) - 1;
    if (resent <= 0) continue;
    findings.push({
      pattern: "context_bloat",
      span_ids: [item.span_id, followUp.span_id],
      tokens_wasted_est: resultTokens * resent,
      cost_usd_est: null,
      sentence:
        `One ${string(item, "gen_ai.tool.name") ?? "tool"} result of ${resultTokens} estimated tokens was ` +
        `equivalent to ${Math.round((resultTokens / inputTokens) * 100)}% of the next request (${inputTokens} tokens) ` +
        `and appeared in ${resent} model call(s) after its first delivery.`,
    });
  }
  return findings;
}

export function failedToolLoops(items: readonly Item[]): Finding[] {
  const failures = [...items].toSorted(byStart).filter((item) => isTool(item) && failed(item));
  const groups = new Map<string, Item[]>();
  for (const item of failures) {
    const key = `${item.trace_id}|${string(item, "gen_ai.tool.name") ?? item.name}|${string(item, "error.type") ?? item.status ?? "error"}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const findings: Finding[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    const last = group.at(-1);
    if (first === undefined || last === undefined || group.length < 2) continue;
    const between = items.filter(
      (item) =>
        isChat(item) &&
        item.trace_id === first.trace_id &&
        item.start_timestamp > first.start_timestamp &&
        item.start_timestamp < last.start_timestamp,
    );
    findings.push({
      pattern: "failed_tool_loop",
      span_ids: group.map((item) => item.span_id),
      tokens_wasted_est: 0,
      cost_usd_est: null,
      sentence:
        `${string(first, "gen_ai.tool.name") ?? "tool"} failed ${group.length} times with the same error. ` +
        `The ${between.length} model call(s) between the first and last failure are counted separately in measured input.`,
    });
  }
  return findings;
}

export function detect({ items, pricePerToken }: AuditInput): Finding[] {
  const duplicates = duplicateToolCalls(items);
  const findings = [
    ...duplicates,
    ...retryStorms(items),
    ...contextBloat(items, 0.4, duplicates),
    ...failedToolLoops(items),
  ].toSorted((left, right) => right.tokens_wasted_est - left.tokens_wasted_est);
  return findings.map((finding) => ({
    ...finding,
    cost_usd_est: money(finding.tokens_wasted_est, pricePerToken),
  }));
}

export type Totals = {
  chats: number;
  chatsWithUsage: number;
  tools: number;
  failedTools: number;
  cacheHits: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  estWastedTokens: number;
};

/** Token usage and calculated cost come from their respective span attributes. */
export function totals(items: readonly Item[]): Totals {
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let costKnown = false;
  let chats = 0;
  let chatsWithUsage = 0;
  let tools = 0;
  let failedTools = 0;
  let cacheHits = 0;
  for (const item of items) {
    if (isChat(item)) {
      chats += 1;
      const input = number(item, "gen_ai.usage.input_tokens");
      if (input !== null) {
        inputTokens += input;
        chatsWithUsage += 1;
      }
      outputTokens += number(item, "gen_ai.usage.output_tokens") ?? 0;
      const cost = number(item, "gen_ai.cost.total_tokens");
      if (cost !== null) {
        costUsd += cost;
        costKnown = true;
      }
    }
    if (isTool(item)) {
      tools += 1;
      if (failed(item)) failedTools += 1;
      if (flag(item, "wastewatch.cache_hit")) cacheHits += 1;
    }
  }
  return {
    chats,
    chatsWithUsage,
    tools,
    failedTools,
    cacheHits,
    inputTokens,
    outputTokens,
    costUsd: costKnown ? costUsd : null,
    estWastedTokens: 0,
  };
}
