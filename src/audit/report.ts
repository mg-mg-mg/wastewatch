import { PRICES } from "../telemetry/cost.ts";
import type { Item } from "../telemetry/ledger.ts";
import { detect, totals, type Finding } from "./detect.ts";

export type AuditReport = {
  measured: ReturnType<typeof totals> & { estWastedTokens: number };
  findings: Finding[];
  text: string;
};

function usd(value: number): string {
  return `$${value.toFixed(value < 0.01 ? 6 : 4)}`;
}

export function audit(items: readonly Item[], pricePerToken: number | null = null): AuditReport {
  const findings = detect({ items, pricePerToken });
  const measured = totals(items);
  const estWastedTokens = findings.reduce((sum, finding) => sum + finding.tokens_wasted_est, 0);
  const share =
    measured.chats === 0 || measured.chatsWithUsage < measured.chats
      ? "n/a"
      : `${measured.inputTokens === 0 ? 0 : Math.round((estWastedTokens / measured.inputTokens) * 100)}% of measured input`;
  let publishedCost = 0;
  let pricedCalls = 0;
  for (const { op, attributes } of items) {
    const model = attributes["gen_ai.response.model"];
    const cost = attributes["gen_ai.cost.total_tokens"];
    if (op === "gen_ai.chat" && typeof cost === "number" && typeof model === "string" && Object.hasOwn(PRICES, model)) {
      publishedCost += cost;
      pricedCalls += 1;
    }
  }
  const lines: string[] = [];

  lines.push("WasteWatch audit");
  lines.push(
    `spans: ${items.length} · model calls: ${measured.chats} · tool calls: ${measured.tools} (failed ${measured.failedTools}, cache hits ${measured.cacheHits})`,
  );
  lines.push(
    `measured: input ${measured.inputTokens} tokens from ${measured.chatsWithUsage} of ${measured.chats} model calls · output ${measured.outputTokens} tokens`,
  );
  lines.push(
    pricedCalls === 0
      ? "calculated: cost n/a"
      : `calculated: cost ${usd(publishedCost)} from published per-million prices for ${pricedCalls} of ${measured.chats} model calls`,
  );
  const wasteCost =
    pricePerToken === null
      ? ""
      : ` · ${usd(estWastedTokens * pricePerToken)} at $${pricePerToken * 1_000_000}/M input tokens`;
  lines.push(`estimated waste: ${estWastedTokens} tokens (share: ${share})${wasteCost}`);
  lines.push("");

  if (findings.length === 0) {
    lines.push("No waste pattern found in this run.");
  } else {
    findings.forEach((finding, index) => {
      lines.push(`${index + 1}. [${finding.pattern}] ${finding.tokens_wasted_est} tokens est.`);
      lines.push(`   ${finding.sentence}`);
      lines.push(`   spans: ${finding.span_ids.slice(0, 4).join(", ")}`);
    });
  }

  return {
    measured: { ...measured, estWastedTokens },
    findings,
    text: lines.join("\n"),
  };
}
