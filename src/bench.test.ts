import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Sentry from "@sentry/bun";
import { appendRun, bench, loadFixturesFor, ResultsSchema, runOne, summarize } from "./bench.ts";
import { buildDemo } from "./demo/build.ts";
import { readLedger } from "./telemetry/ledger.ts";

function stubFetch(implementation: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch {
  return Object.assign(implementation, { preconnect: () => undefined });
}

test("a fully metered legacy pair keeps usage but cannot supply cost comparisons or resume", async () => {
  const cwd = process.cwd();
  const directory = await mkdtemp(join(tmpdir(), "wastewatch-legacy-"));
  const fetch = spyOn(globalThis, "fetch");
  const previousPrice = process.env.WASTEWATCH_ASSUME_PRICE;
  try {
    process.chdir(directory);
    delete process.env.WASTEWATCH_ASSUME_PRICE;
    fetch.mockImplementation(
      stubFetch(async () =>
        Response.json({
          model: "test-model",
          choices: [{ message: { content: '{"action":"final","answer":"done"}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        }),
      ),
    );
    const results = await bench({
      baseUrl: "https://example.invalid",
      model: "test-model",
      temperature: 0,
      reps: 1,
      fixtures: loadFixturesFor("checkout-429"),
      log: () => undefined,
    });
    const [before, after] = results.runs;
    if (!before || !after) throw new Error("pair required");
    const saved = JSON.stringify({
      ...results,
      assumedPriceUsdPerMillion: undefined,
      runs: [
        { ...before, chatsWithPrice: 1, costUsd: 0.00026 },
        { ...after, chatsWithPrice: 1, costUsd: 0.00013 },
      ],
    });
    const file = Bun.file("bench/results.json");
    await Bun.write(file, saved);
    const legacy = ResultsSchema.parse(await file.json());
    expect(legacy.assumedPriceUsdPerMillion).toBeUndefined();
    expect(legacy.runs).toMatchObject([
      { chats: 1, chatsWithUsage: 1, chatsWithPrice: 1, inputTokens: 100, outputTokens: 10, costUsd: 0.00026 },
      { chats: 1, chatsWithUsage: 1, chatsWithPrice: 1, inputTokens: 100, outputTokens: 10, costUsd: 0.00013 },
    ]);
    expect(legacy.paired?.pairs).toBe(1);
    for (const mode of ["v0-naive", "v1-hardened"] as const) {
      const expected = { pricedRuns: 1, medianInputTokens: 100, medianOutputTokens: 10, medianCostUsd: null };
      expect(legacy.summary[mode]).toMatchObject(expected);
      expect(legacy.paired?.[mode]).toMatchObject(expected);
    }
    const html = await Bun.file(await buildDemo()).text();
    expect(html).toContain("<span>Input tokens / run</span><b>unchanged</b>");
    expect(html).toContain("<span>Cost / run</span><b>n/a</b>");
    expect(html).toContain("<th>Cost / run (median)</th><td>n/a</td><td>n/a</td>");
    for (const price of [undefined, "2"]) {
      if (price !== undefined) process.env.WASTEWATCH_ASSUME_PRICE = price;
      expect(await appendRun(before).catch((error: unknown) => error)).toHaveProperty(
        "message",
        expect.stringContaining("Delete bench/results.json and rerun"),
      );
      expect(await file.text()).toBe(saved);
    }
  } finally {
    if (previousPrice === undefined) delete process.env.WASTEWATCH_ASSUME_PRICE;
    else process.env.WASTEWATCH_ASSUME_PRICE = previousPrice;
    fetch.mockRestore();
    await Sentry.close(5000);
    process.chdir(cwd);
    await rm(directory, { recursive: true, force: true });
  }
});

test("benchmark compares fully metered pairs and refuses to merge different configurations", async () => {
  const [fixture] = loadFixturesFor("checkout-429");
  if (fixture === undefined) throw new Error("fixture required");
  const options = {
    baseUrl: "https://user:password@api.groq.com/path-secret?key=query-secret#fragment-secret",
    model: "test-alias",
    temperature: 0,
    reps: 2,
    fixtures: [fixture],
    log: () => undefined,
  };
  const cwd = process.cwd();
  const directory = await mkdtemp(join(tmpdir(), "wastewatch-test-"));
  process.chdir(directory);
  const fetch = spyOn(globalThis, "fetch");
  const previousPrice = process.env.WASTEWATCH_ASSUME_PRICE;
  const stub = (reply: () => Response) => stubFetch(() => Promise.resolve(reply()));
  const success = (input: number | null = 100, model = "gpt-4.1") =>
    Response.json({
      model,
      choices: [{ message: { content: '{"action":"final","answer":"done"}' }, finish_reason: "stop" }],
      ...(input === null ? {} : { usage: { prompt_tokens: input, completion_tokens: 10 } }),
    });
  try {
    delete process.env.WASTEWATCH_ASSUME_PRICE;
    fetch.mockImplementation(stub(success));
    const before1 = await runOne(fixture, "v0-naive", 1, options);
    const previousClient = Sentry.getClient();
    expect(before1).toMatchObject({
      sent: true,
      completed: true,
      chats: 1,
      chatsWithUsage: 1,
      chatsWithPrice: 1,
      endpoint: "https://api.groq.com",
    });
    expect(before1.chatDurationsMs).toHaveLength(1);

    fetch.mockImplementationOnce(stub(() => new Response("provider-body-secret", { status: 401 })));
    const failed = await runOne(fixture, "v1-hardened", 3, options);
    expect(previousClient?.getOptions().enabled).toBe(false);
    expect(failed).toMatchObject({ completed: false, sent: true, turns: 1, failure: "ModelError http 401" });

    fetch.mockImplementationOnce(
      stub(() => {
        const transport = Sentry.getClient()?.getTransport();
        if (transport === undefined) throw new Error("transport required");
        const flush = transport.flush.bind(transport);
        spyOn(transport, "flush").mockImplementation(async (timeout) => {
          await flush(timeout);
          return false;
        });
        return success();
      }),
    );
    const unsent = await runOne(fixture, "v1-hardened", 1, options);
    expect(unsent).toMatchObject({ sent: false, completed: true, inputTokens: 100 });

    fetch.mockImplementationOnce(stub(() => success(null)));
    const unmetered = await runOne(fixture, "v1-hardened", 4, options);
    expect(unmetered).toMatchObject({ sent: true, completed: true, chats: 1, chatsWithUsage: 0 });
    fetch.mockImplementationOnce(stub(() => success(120)));
    const before2 = await runOne(fixture, "v0-naive", 2, options);
    fetch.mockImplementationOnce(stub(() => success(60)));
    const after2 = await runOne(fixture, "v1-hardened", 2, options);
    const { summary, paired } = summarize(
      [
        { ...before1, chatDurationsMs: Array<number>(20).fill(10), p95ChatMs: 10 },
        { ...before2, chatDurationsMs: [90], p95ChatMs: 90 },
        failed,
        { ...unsent, inputTokens: 0, outputTokens: 0, wallMs: 0 },
        { ...unmetered, costUsd: 0, wallMs: after2.wallMs, chatDurationsMs: after2.chatDurationsMs },
        after2,
      ],
      null,
    );
    expect(summary["v0-naive"]).toMatchObject({
      meteredRuns: 2,
      pricedRuns: 2,
      pairedRuns: 1,
      medianInputTokens: 100,
      p95ChatMs: 10,
    });
    expect(summary["v1-hardened"]).toMatchObject({
      runs: 4,
      evidenceRuns: 2,
      meteredRuns: 1,
      pricedRuns: 1,
      failedRuns: 1,
      pairedRuns: 1,
      medianInputTokens: 60,
      medianOutputTokens: 10,
      medianCostUsd: after2.costUsd,
      medianWallMs: after2.wallMs,
      p95ChatMs: after2.p95ChatMs,
    });
    expect(paired).toMatchObject({
      pairs: 1,
      "v0-naive": {
        medianInputTokens: 120,
        medianOutputTokens: 10,
        medianWallMs: before2.wallMs,
        medianCostUsd: before2.costUsd,
      },
      "v1-hardened": {
        medianInputTokens: 60,
        medianOutputTokens: 10,
        medianWallMs: after2.wallMs,
        medianCostUsd: after2.costUsd,
      },
    });
    expect(summarize([before2, { ...before2 }, after2], null).paired?.pairs).toBe(1);

    await appendRun(before1);
    await appendRun({ ...unmetered, repetition: 1 });
    const unmatched = await appendRun({ ...after2, fixtureId: "api-db-pool", repetition: 1 });
    expect(unmatched.paired).toBeNull();
    const noPair = await Bun.file(await buildDemo()).text();
    expect(noPair).toContain("Comparison uses 0 fully metered pairs");
    expect(noPair).not.toContain("first eligible pair");
    expect(noPair).toContain("<b>n/a</b><span>v0 → v1 median</span>");

    const alternateEndpoint = await runOne(fixture, "v0-naive", 3, {
      ...options,
      baseUrl: "https://api.groq.com/other-path",
    });
    const saved = await Bun.file("bench/results.json").text();
    for (const mismatch of [
      { ...before1, model: "other-model" },
      { ...before1, temperature: 0.5 },
      alternateEndpoint,
    ]) {
      const error = await appendRun(mismatch).catch((reason: unknown) => reason);
      expect(error).toHaveProperty(
        "message",
        expect.stringContaining("Delete bench/results.json to use a new configuration"),
      );
    }
    expect(await Bun.file("bench/results.json").text()).toBe(saved);

    // Simulate a saved record from before flush results and redaction were recorded.
    const results = await Bun.file("bench/results.json").json();
    await Bun.write(
      "bench/results.json",
      JSON.stringify({
        ...results,
        assumedPriceUsdPerMillion: undefined,
        endpoint: options.baseUrl,
        runs: [
          { ...before1, chatsWithUsage: undefined, chatsWithPrice: undefined },
          {
            ...failed,
            endpoint: options.baseUrl,
            failure: "provider-body-secret",
            sent: undefined,
            completed: undefined,
          },
        ],
      }),
    );
    const raw = await Bun.file("bench/results.json").json();
    const legacy = ResultsSchema.parse(raw);
    expect(legacy.assumedPriceUsdPerMillion).toBeUndefined();
    expect(legacy.paired?.["v0-naive"].medianCostUsd ?? null).toBeNull();
    expect(legacy.summary["v0-naive"]).toMatchObject({ evidenceRuns: 1, meteredRuns: 0, medianInputTokens: null });
    expect(legacy.runs[0]?.chatsWithPrice).toBe(1);
    // Exercise redaction on a mergeable file with explicit price provenance.
    await Bun.write("bench/results.json", JSON.stringify({ ...raw, assumedPriceUsdPerMillion: null }));
    for (const run of [before1, unsent, before2, after2]) await appendRun(run);
    const persisted = await Bun.file("bench/results.json").text();
    const html = await Bun.file(await buildDemo()).text();
    for (const secret of ["password", "path-secret", "query-secret", "fragment-secret", "provider-body-secret"]) {
      expect(persisted).not.toContain(secret);
      expect(html).not.toContain(secret);
    }
    expect(persisted).toContain('"failure": "Run failed"');
    expect(html).toContain("WasteWatch estimates repeated input from local spans");
    expect(html).toContain("Failed tool spans");
    expect(html).toContain("Completed runs with successful SDK flush");
    expect(html).toContain("These traces and audits use the first eligible pair.");
    expect(html).toContain('<span class="track"><span class="bar"');
    expect(html).toContain("1 fixture × 2 modes × 3 repetitions");
    expect(html).toContain("5 recorded runs");
    expect(html).toContain("Comparison uses 1 fully metered pair");
    expect(html).toContain("<b>50% less</b><span>v0 → v1 median</span>");
    expect(html).toContain("<b>$0.00012 less</b><span>v0 → v1 median</span>");
    expect(html).toContain(before2.runId);
    expect(html).toContain(after2.runId);
    expect(html).not.toContain(before1.runId);
    expect(html).not.toContain(unsent.runId);

    await appendRun({ ...before2, inputTokens: 1_000 });
    for (const [inputTokens, delta] of [
      [1_100, "10% more"],
      [1_010, "1% more"],
      [1_001, "less than 1% more"],
      // A change the rounded percentage would show as 1% is still below 1%.
      [1_005, "less than 1% more"],
      [1_009, "less than 1% more"],
      [1_000, "unchanged"],
      [999, "less than 1% less"],
      [995, "less than 1% less"],
      [991, "less than 1% less"],
      [990, "1% less"],
      [900, "10% less"],
    ] as const) {
      await appendRun({ ...after2, inputTokens });
      expect(await Bun.file(await buildDemo()).text()).toContain(`<span>Input tokens / run</span><b>${delta}</b>`);
    }

    await appendRun({ ...before2, inputTokens: 0 });
    expect(await Bun.file(await buildDemo()).text()).toContain("<span>Input tokens / run</span><b>n/a</b>");

    await appendRun({ ...after2, repetition: 1, costUsd: null, chatsWithPrice: 0 });
    const staggeredPrices = await appendRun({ ...before2, chats: 2, chatsWithUsage: 2, chatsWithPrice: 1 });
    expect(staggeredPrices.summary["v0-naive"].pricedRuns).toBe(1);
    expect(staggeredPrices.summary["v1-hardened"].pricedRuns).toBe(1);
    expect(staggeredPrices.paired).toMatchObject({
      pairs: 2,
      "v0-naive": { medianCostUsd: null },
      "v1-hardened": { medianCostUsd: null },
    });
    const unpricedDemo = await Bun.file(await buildDemo()).text();
    expect(unpricedDemo).toContain("<span>Cost / run</span><b>n/a</b>");
    expect(unpricedDemo).toContain("<th>Cost / run (median)</th><td>n/a</td><td>n/a</td>");

    await rm("bench/results.json");
    process.env.WASTEWATCH_ASSUME_PRICE = " 2.0 ";
    fetch.mockImplementation(stub(() => success(100, "test-model")));
    const assumedBefore = await runOne(fixture, "v0-naive", 5, options);
    expect(assumedBefore.costUsd).toBe(0.00026);
    const chat = (await readLedger(assumedBefore.runId)).find(({ op }) => op === "gen_ai.chat");
    expect(chat?.attributes["gen_ai.cost.assumed"]).toBe(true);

    await appendRun(assumedBefore);
    const assumedFile = Bun.file("bench/results.json");
    const savedAssumption = await assumedFile.text();
    expect(savedAssumption).toContain('"assumedPriceUsdPerMillion": 2');
    process.env.WASTEWATCH_ASSUME_PRICE = "1";
    const priceMismatch = await appendRun(assumedBefore).catch((reason: unknown) => reason);
    expect(priceMismatch).toHaveProperty(
      "message",
      expect.stringContaining("assumed price. Delete bench/results.json to use a new configuration"),
    );
    expect(await assumedFile.text()).toBe(savedAssumption);

    process.env.WASTEWATCH_ASSUME_PRICE = "2";
    const assumedPair = await appendRun(await runOne(fixture, "v1-hardened", 5, options));
    expect(assumedPair.paired).toMatchObject({
      pairs: 1,
      "v0-naive": { pricedRuns: 1, medianCostUsd: null },
      "v1-hardened": { pricedRuns: 1, medianCostUsd: null },
    });
    expect(await Bun.file(await buildDemo()).text()).toContain("<span>Cost / run</span><b>n/a</b>");
  } finally {
    if (previousPrice === undefined) delete process.env.WASTEWATCH_ASSUME_PRICE;
    else process.env.WASTEWATCH_ASSUME_PRICE = previousPrice;
    fetch.mockRestore();
    await Sentry.close(5000);
    process.chdir(cwd);
    await rm(directory, { recursive: true, force: true });
  }
});

test("a stalled v0 cell records its attempted turns and the matrix continues", async () => {
  const fixtures = loadFixturesFor("checkout-429");
  const cwd = process.cwd();
  const directory = await mkdtemp(join(tmpdir(), "wastewatch-timeout-"));
  const previousTimeout = process.env.WASTEWATCH_RUN_TIMEOUT_MS;
  const previousPrice = process.env.WASTEWATCH_ASSUME_PRICE;
  const fetch = spyOn(globalThis, "fetch");
  const reply = (content: string) =>
    Response.json({ model: "test-model", choices: [{ message: { content }, finish_reason: "stop" }] });
  try {
    process.chdir(directory);
    process.env.WASTEWATCH_RUN_TIMEOUT_MS = "150";
    process.env.WASTEWATCH_ASSUME_PRICE = "0";
    fetch
      .mockResolvedValueOnce(
        reply('{"action":"tools","calls":[{"id":"c1","tool":"service_health","args":{"service":"payment"}}]}'),
      )
      .mockImplementationOnce(
        stubFetch((_request, init) => {
          const signal = init?.signal;
          if (signal === undefined || signal === null) throw new Error("Expected an abort signal");
          return new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(new Error("Request aborted")), { once: true });
          });
        }),
      )
      .mockImplementation(stubFetch(() => Promise.resolve(reply('{"action":"final","answer":"done"}'))));
    const { runs, assumedPriceUsdPerMillion } = await bench({
      baseUrl: "https://example.invalid",
      model: "test-model",
      temperature: 0,
      reps: 1,
      fixtures,
      log: () => undefined,
    });
    expect(runs).toMatchObject([
      { mode: "v0-naive", completed: false, stop: "error", failure: "ModelError aborted", turns: 2, chats: 2 },
      { mode: "v1-hardened", completed: true, failure: null },
    ]);
    expect(assumedPriceUsdPerMillion).toBe(0);
    expect(await Bun.file("bench/results.json").text()).toContain('"assumedPriceUsdPerMillion": 0');
  } finally {
    if (previousTimeout === undefined) delete process.env.WASTEWATCH_RUN_TIMEOUT_MS;
    else process.env.WASTEWATCH_RUN_TIMEOUT_MS = previousTimeout;
    if (previousPrice === undefined) delete process.env.WASTEWATCH_ASSUME_PRICE;
    else process.env.WASTEWATCH_ASSUME_PRICE = previousPrice;
    fetch.mockRestore();
    await Sentry.close(5000);
    process.chdir(cwd);
    await rm(directory, { recursive: true, force: true });
  }
});
