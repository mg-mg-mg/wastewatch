import type { Usage } from "../model/client.ts";

type Prices = { input: number; output: number };

export const PRICES: Readonly<Partial<Record<string, Prices>>> = {
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4o-mini
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4.1-mini
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4.1
  "gpt-4.1": { input: 2, output: 8 },
  // Gemini Developer API paid-tier standard rates in USD per million tokens (Free tier is $0),
  // https://aistudio.google.com/docs/models/gemini-3.1-flash-lite (checked 2026-12-20)
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
};

export function priceFor(model?: string): (Prices & { assumed: boolean }) | null {
  const published = model !== undefined && Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (published !== undefined) return { ...published, assumed: false };

  const input = Number(process.env.WASTEWATCH_ASSUME_PRICE?.trim() || NaN);
  const output = input * 3;
  return Number.isFinite(output) && input >= 0 ? { input, output, assumed: true } : null;
}

export function costUsd(model: string, usage: Usage, price = priceFor(model)): number | null {
  return price === null ? null : (usage.input * price.input + usage.output * price.output) / 1_000_000;
}
