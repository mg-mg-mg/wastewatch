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

function isTool(item: Item): boolean {
  return item.op === "gen_ai.execute_tool";
}

function isChat(item: Item): boolean {
  return item.op === "gen_ai.chat";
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

/** Chat spans that ran after the given span, i.e. how many more times its result was resent. */
function chatsAfter(items: readonly Item[], span: Item): number {
  return items.filter((item) => isChat(item) && item.start_timestamp > span.start_timestamp).length;
}

export function duplicateToolCalls(items: readonly Item[]): Finding[] {
  const seen = new Map<string, Item>();
  const findings: Finding[] = [];
  for (const item of [...items].toSorted(byStart).filter(isTool)) {
    if (string(item, "wastewatch.cache_hit") === "true") continue;
    const key = toolKey(item);
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, item);
      continue;
    }
    const reused = chatsAfter(items, item);
    const tokens = estimateTokens(resultText(item)) * Math.max(reused, 1);
    findings.push({
      pattern: "duplicate_tool_call",
      span_ids: [first.span_id, item.span_id],
      tokens_wasted_est: tokens,
      cost_usd_est: money(tokens, null),
      sentence:
        `${string(item, "gen_ai.tool.name") ?? "tool"} was called with identical arguments ${reused + 1} more than once; ` +
        `the same ${estimateTokens(resultText(item))}-token result was sent again on the ${reused} later turn(s).`,
    });
  }
  return findings;
}

export function retryStorms(items: readonly Item[]): Finding[] {
  const findings: Finding[] = [];
  const groups = new Map<string, Item[]>();
  for (const item of [...items].toSorted(byStart).filter(isTool)) {
    const attempt = number(item, "wastewatch.attempt") ?? 1;
    if (attempt < 2) continue;
    const key = toolKey(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const first = group[0];
    if (first === undefined || group.length < 2) continue;
    const tokens = group.reduce((sum, item) => sum + estimateTokens(resultText(item)), 0);
    findings.push({
      pattern: "retry_storm",
      span_ids: group.map((item) => item.span_id),
      tokens_wasted_est: tokens,
      cost_usd_est: money(tokens, null),
      sentence:
        `${string(first, "gen_ai.tool.name") ?? "tool"} was retried ${group.length} times in a row ` +
        `after the same failure; each retry resent the request and produced no new information.`,
    });
  }
  return findings;
}

export function contextBloat(items: readonly Item[], share = 0.4): Finding[] {
  const findings: Finding[] = [];
  for (const item of [...items].toSorted(byStart).filter(isTool)) {
    const resultTokens = estimateTokens(resultText(item));
    const after = items
      .filter((candidate) => isChat(candidate) && candidate.start_timestamp > item.start_timestamp)
      .slice(0, 1);
    const followUp = after[0];
    if (followUp === undefined) continue;
    const inputTokens = number(followUp, "gen_ai.usage.input_tokens");
    if (inputTokens === null || inputTokens === 0) continue;
    if (resultTokens / inputTokens < share) continue;
    const resent = chatsAfter(items, item);
    const tokens = resultTokens * resent;
    findings.push({
      pattern: "context_bloat",
      span_ids: [item.span_id, followUp.span_id],
      tokens_wasted_est: tokens,
      cost_usd_est: money(tokens, null),
      sentence:
        `One ${string(item, "gen_ai.tool.name") ?? "tool"} result of ${resultTokens} estimated tokens was ` +
        `${Math.round((resultTokens / inputTokens) * 100)}% of the next request (${inputTokens} tokens) and stayed in context for ${resent} more turn(s).`,
    });
  }
  return findings;
}

export function failedToolLoops(items: readonly Item[]): Finding[] {
  const failures = [...items]
    .toSorted(byStart)
    .filter((item) => isTool(item) && (string(item, "error.type") !== null || item.status === "error"));
  const groups = new Map<string, Item[]>();
  for (const item of failures) {
    const key = `${string(item, "gen_ai.tool.name") ?? item.name}|${string(item, "error.type") ?? item.status ?? "error"}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const findings: Finding[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (first === undefined || group.length < 2) continue;
    const last = group[group.length - 1];
    const microseconds = last === undefined ? 0 : last.start_timestamp - first.start_timestamp;
    const between = items.filter(
      (item) =>
        isChat(item) &&
        last !== undefined &&
        item.start_timestamp >= first.start_timestamp &&
        item.start_timestamp <= last.start_timestamp,
    );
    const tokens = between.reduce((sum, item) => sum + (number(item, "gen_ai.usage.input_tokens") ?? 0), 0);
    findings.push({
      pattern: "failed_tool_loop",
      span_ids: group.map((item) => item.span_id),
      tokens_wasted_est: tokens,
      cost_usd_est: money(tokens, null),
      sentence:
        `${string(first, "gen_ai.tool.name") ?? "tool"} failed ${group.length} times with the same error ` +
        `over ${Math.round(microseconds)}s, and ${between.length} model call(s) ran between the first and last failure.`,
    });
  }
  return findings;
}

export function detect({ items, pricePerToken }: AuditInput): Finding[] {
  const findings = [
    ...duplicateToolCalls(items),
    ...retryStorms(items),
    ...contextBloat(items),
    ...failedToolLoops(items),
  ].toSorted((left, right) => right.tokens_wasted_est - left.tokens_wasted_est);
  return findings.map((finding) => ({
    ...finding,
    cost_usd_est: money(finding.tokens_wasted_est, pricePerToken),
  }));
}

export type Totals = {
  chats: number;
  tools: number;
  failedTools: number;
  cacheHits: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  estWastedTokens: number;
};

/** Measured numbers come from `gen_ai.usage.*`; only the waste column is an estimate. */
export function totals(items: readonly Item[]): Totals {
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let costKnown = false;
  let chats = 0;
  let tools = 0;
  let failedTools = 0;
  let cacheHits = 0;
  for (const item of items) {
    if (isChat(item)) {
      chats += 1;
      inputTokens += number(item, "gen_ai.usage.input_tokens") ?? 0;
      outputTokens += number(item, "gen_ai.usage.output_tokens") ?? 0;
      const cost = number(item, "gen_ai.cost.total_tokens");
      if (cost !== null) {
        costUsd += cost;
        costKnown = true;
      }
    }
    if (isTool(item)) {
      tools += 1;
      if (string(item, "error.type") !== null || item.status === "error") failedTools += 1;
      if (string(item, "wastewatch.cache_hit") === "true") cacheHits += 1;
    }
  }
  return {
    chats,
    tools,
    failedTools,
    cacheHits,
    inputTokens,
    outputTokens,
    costUsd: costKnown ? costUsd : null,
    estWastedTokens: 0,
  };
}
