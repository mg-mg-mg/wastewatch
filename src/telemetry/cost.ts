import type { Usage } from "../model/client.ts";

type Prices = { input: number; output: number };

export const PRICES: Readonly<Partial<Record<string, Prices>>> = {
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4o-mini
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4.1-mini
  "gpt-4.1-mini": { input: 0.4, output: 1.6 },
  // Standard rates in USD per million tokens, https://developers.openai.com/api/docs/models/gpt-4.1
  "gpt-4.1": { input: 2, output: 8 },
};

// With WASTEWATCH_ASSUME_PRICE set, estimate unknown models at $2 input and $6 output per million.
const FALLBACK: Prices = { input: 2, output: 6 };

export function costUsd(model: string, usage: Usage): number | null {
  const known = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  const price = known ?? (process.env.WASTEWATCH_ASSUME_PRICE === undefined ? undefined : FALLBACK);
  return price ? (usage.input * price.input + usage.output * price.output) / 1_000_000 : null;
}
