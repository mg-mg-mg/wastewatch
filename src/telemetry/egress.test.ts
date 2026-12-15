import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const childFlag = "--egress-child";

if (process.argv[2] === childFlag) {
  const requests: Headers[] = [];
  globalThis.fetch = Object.assign(
    (_url: string | URL | Request, init?: RequestInit) => {
      requests.push(new Headers(init?.headers));
      return Promise.resolve(
        Response.json({
          model: "test-model",
          choices: [{ message: { content: '{"action":"final","answer":"done"}' }, finish_reason: "stop" }],
        }),
      );
    },
    { preconnect: () => undefined },
  );

  const { loadFixturesFor, runOne } = await import("../bench.ts");
  const fixtures = loadFixturesFor("checkout-429");
  const [fixture] = fixtures;
  assert.ok(fixture);
  const run = await runOne(fixture, "v0-naive", 1, {
    baseUrl: "https://example.invalid",
    model: "test-model",
    temperature: 0,
    reps: 1,
    fixtures,
    log: () => undefined,
  });
  assert.equal(run.completed, true);
  assert.equal(run.turns, 1);
  assert.deepEqual(
    requests.map((headers) => ({ sentryTrace: headers.has("sentry-trace"), baggage: headers.has("baggage") })),
    [{ sentryTrace: false, baggage: false }],
  );
} else {
  test("a real model request carries no Sentry trace or baggage headers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "wastewatch-egress-"));
    try {
      // A fresh process lets Sentry wrap the stub before other tests initialize the SDK.
      const result = Bun.spawnSync({ cmd: [process.execPath, import.meta.path, childFlag], cwd: directory });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
