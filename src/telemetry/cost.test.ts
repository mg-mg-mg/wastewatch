import { expect, test } from "bun:test";
import { costUsd, PRICES } from "./cost.ts";

test("known models use the published per-million rate", () => {
  const price = PRICES["gpt-4o-mini"];
  expect(price).toBeDefined();
  const cost = costUsd("gpt-4o-mini", { input: 1_000_000, output: 1_000_000 });
  expect(cost).toBeCloseTo((price?.input ?? 0) + (price?.output ?? 0), 6);
});

test("an unknown model has no cost unless a price assumption is enabled", () => {
  const before = process.env["WASTEWATCH_ASSUME_PRICE"];
  process.env["WASTEWATCH_ASSUME_PRICE"] = "1";
  const assumed = costUsd("mystery-model", { input: 1_000_000, output: 0 });
  expect(assumed).toBeGreaterThan(0);
  delete process.env["WASTEWATCH_ASSUME_PRICE"];
  expect(costUsd("mystery-model", { input: 1_000_000, output: 0 })).toBeNull();
  if (before !== undefined) process.env["WASTEWATCH_ASSUME_PRICE"] = before;
});
