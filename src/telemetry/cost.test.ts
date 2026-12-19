import { expect, test } from "bun:test";
import { costUsd, priceFor } from "./cost.ts";

test("known models use the published per-million rate", () => {
  expect(priceFor("gpt-4o-mini")).toEqual({ input: 0.15, output: 0.6, assumed: false });
  expect(priceFor("gemini-3.1-flash-lite")).toEqual({ input: 0.25, output: 1.5, assumed: false });
});

test("an unknown model uses the assumed input price and triple that price for output", () => {
  const before = process.env["WASTEWATCH_ASSUME_PRICE"];
  try {
    process.env["WASTEWATCH_ASSUME_PRICE"] = " 1.25 ";
    expect(priceFor("mystery-model")).toEqual({ input: 1.25, output: 3.75, assumed: true });
    expect(priceFor()).toEqual(priceFor("mystery-model"));
    expect(costUsd("mystery-model", { input: 1_000_000, output: 1_000_000 })).toBe(5);
    expect(priceFor("gpt-4o-mini")).toEqual({ input: 0.15, output: 0.6, assumed: false });
    delete process.env["WASTEWATCH_ASSUME_PRICE"];
    expect(priceFor("mystery-model")).toBeNull();
    expect(costUsd("mystery-model", { input: 1, output: 1 })).toBeNull();
  } finally {
    if (before !== undefined) process.env["WASTEWATCH_ASSUME_PRICE"] = before;
    else delete process.env["WASTEWATCH_ASSUME_PRICE"];
  }
});
