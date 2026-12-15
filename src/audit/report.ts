import type { Item } from "../telemetry/ledger.ts";
import { detect, totals, type Finding } from "./detect.ts";

export type AuditReport = {
  measured: ReturnType<typeof totals> & { estWastedTokens: number };
  findings: Finding[];
  text: string;
};

function usd(value: number | null): string {
  if (value === null) return "unknown";
  return `$${value.toFixed(value < 0.01 ? 6 : 4)}`;
}

export function audit(items: readonly Item[], pricePerToken: number | null = null): AuditReport {
  const findings = detect({ items, pricePerToken });
  const measured = totals(items);
  const estWastedTokens = findings.reduce((sum, finding) => sum + finding.tokens_wasted_est, 0);
  const share =
    measured.chatsWithUsage < measured.chats
      ? "n/a"
      : `${measured.inputTokens === 0 ? 0 : Math.round((estWastedTokens / measured.inputTokens) * 100)}% of measured input`;
  const lines: string[] = [];

  lines.push("WasteWatch audit");
  lines.push(
    `spans: ${items.length} · model calls: ${measured.chats} · tool calls: ${measured.tools} (failed ${measured.failedTools}, cache hits ${measured.cacheHits})`,
  );
  lines.push(
    `measured: input ${measured.inputTokens} tokens from ${measured.chatsWithUsage} of ${measured.chats} model calls · output ${measured.outputTokens} tokens · cost ${usd(measured.costUsd)}`,
  );
  lines.push(
    `estimated waste: ${estWastedTokens} tokens (share: ${share}) · ${usd(pricePerToken === null ? null : estWastedTokens * pricePerToken)}`,
  );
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
