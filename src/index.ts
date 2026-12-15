import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as Sentry from "@sentry/bun";
import { HARDENED, NAIVE } from "./agent/modes.ts";
import { runAgent } from "./agent/loop.ts";
import { appendRun, bench, loadFixturesFor, runOne, summarize } from "./bench.ts";
import { buildDemo } from "./demo/build.ts";
import { audit } from "./audit/report.ts";
import { priceFor } from "./telemetry/cost.ts";
import { initSentry } from "./telemetry/instrument.ts";
import { readLedger } from "./telemetry/ledger.ts";
import type { Mode } from "./agent/tools.ts";

type Env = {
  dsn?: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
};

function environment(): Env {
  const dsn = process.env["SENTRY_DSN"]?.trim();
  const apiKey = process.env["WASTEWATCH_API_KEY"]?.trim();
  const rawTemperature = Number(process.env["WASTEWATCH_TEMPERATURE"] ?? "0.2");
  return {
    ...(dsn === undefined || dsn.length === 0 ? {} : { dsn }),
    baseUrl: (process.env["WASTEWATCH_BASE_URL"] ?? "https://text.pollinations.ai/openai").replace(/\/$/u, ""),
    model: process.env["WASTEWATCH_MODEL"] ?? "openai-fast",
    ...(apiKey === undefined || apiKey.length === 0 ? {} : { apiKey }),
    temperature: Number.isFinite(rawTemperature) ? rawTemperature : 0.2,
  };
}

function flag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  return args[index + 1];
}

function isMode(value: string): value is Mode {
  return value === "v0-naive" || value === "v1-hardened";
}

function usage(): string {
  return [
    "wastewatch <command>",
    "  run   --fixture <id> --mode <v0-naive|v1-hardened> [--run-id <id>]",
    "  bench [--fixture <id>|all] [--reps <n>]",
    "  cell  --fixture <id> --mode <mode> [--rep <n>]",
    "  audit --run <runId>",
    "  demo",
  ].join("\n");
}

async function commandRun(args: readonly string[]): Promise<number> {
  const fixtureId = flag(args, "--fixture");
  const modeArg = flag(args, "--mode");
  if (fixtureId === undefined || modeArg === undefined) {
    console.error(usage());
    return 2;
  }
  if (!isMode(modeArg)) {
    console.error(`Unknown mode ${modeArg}`);
    return 2;
  }
  const mode = modeArg;
  const fixture = loadFixturesFor(fixtureId)[0];
  if (fixture === undefined) return 2;

  const env = environment();
  const runId = flag(args, "--run-id") ?? `run-${fixture.id}-${mode}-${Date.now()}`;
  await mkdir(join("runs", runId), { recursive: true });
  initSentry({
    runId,
    environment: "cli",
    release: "wastewatch@0.1.0",
    ...(env.dsn === undefined ? {} : { dsn: env.dsn }),
  });

  const started = performance.now();
  const outcome = await runAgent(
    {
      runId,
      fixture,
      request: { baseUrl: env.baseUrl, model: env.model, temperature: env.temperature, messages: [] },
      signal: AbortSignal.timeout(180_000),
    },
    mode === "v0-naive" ? NAIVE : HARDENED,
  );
  const wallMs = Math.round(performance.now() - started);
  await Sentry.flush(10_000);
  const items = await readLedger(runId);
  const report = audit(items);
  console.log(
    JSON.stringify(
      {
        runId,
        mode,
        fixture: fixture.id,
        turns: outcome.turns,
        stop: outcome.stop,
        wallMs,
        inputTokens: report.measured.inputTokens,
        outputTokens: report.measured.outputTokens,
        costUsd: report.measured.costUsd,
        tools: report.measured.tools,
        failedTools: report.measured.failedTools,
        cacheHits: report.measured.cacheHits,
        estWastedTokens: report.measured.estWastedTokens,
        answer: outcome.answer,
      },
      null,
      2,
    ),
  );
  if (outcome.stop !== "final") {
    console.error(`run stopped early: ${outcome.stop}`);
    return 1;
  }
  return 0;
}

async function commandBench(args: readonly string[]): Promise<number> {
  const env = environment();
  const reps = Number(flag(args, "--reps") ?? "3");
  const fixtures = loadFixturesFor(flag(args, "--fixture"));
  const results = await bench({
    ...(env.dsn === undefined ? {} : { dsn: env.dsn }),
    baseUrl: env.baseUrl,
    model: env.model,
    temperature: env.temperature,
    reps: Number.isFinite(reps) && reps > 0 ? reps : 3,
    fixtures,
    log: (line) => console.log(line),
  });
  const { summary, paired } = results;
  const count = paired?.pairs ?? 0;
  console.log(`\nMedians use ${count} fully metered fixture/repetition ${count === 1 ? "pair" : "pairs"}.`);
  console.log(
    "mode          runs/metered  evidence  priced  failed runs  in(med)  out(med)  cost(med)  wall(med)  failed tools  cache  matched",
  );
  for (const mode of ["v0-naive", "v1-hardened"] as const) {
    const row = summary[mode];
    const comparison = paired?.[mode];
    console.log(
      `${mode.padEnd(13)} ${`${row.runs}/${row.meteredRuns}`.padStart(12)}  ${String(row.evidenceRuns).padStart(8)}  ${String(row.pricedRuns).padStart(6)}  ${String(row.failedRuns).padStart(11)}  ${String(comparison?.medianInputTokens ?? "n/a").padStart(7)}  ${String(comparison?.medianOutputTokens ?? "n/a").padStart(8)}  ${(comparison?.medianCostUsd?.toFixed(6) ?? "n/a").padStart(9)}  ${String(comparison?.medianWallMs ?? "n/a").padStart(9)}  ${String(comparison?.totalFailedTools ?? "n/a").padStart(12)}  ${String(comparison?.totalCacheHits ?? "n/a").padStart(5)}  ${String(comparison?.medianMatched ?? "n/a").padStart(7)}`,
    );
  }
  console.log("\nwrote bench/results.json");
  return 0;
}

/** One benchmark cell: a single run, merged into bench/results.json so long builds can be resumed. */
async function commandCell(args: readonly string[]): Promise<number> {
  const env = environment();
  const fixtureId = flag(args, "--fixture");
  const modeArg = flag(args, "--mode");
  const rep = Number(flag(args, "--rep") ?? "1");
  if (fixtureId === undefined || modeArg === undefined || !isMode(modeArg)) {
    console.error("cell needs --fixture <id> --mode <v0-naive|v1-hardened>");
    return 2;
  }
  const fixture = loadFixturesFor(fixtureId)[0];
  if (fixture === undefined) return 2;
  const record = await runOne(fixture, modeArg, Number.isFinite(rep) && rep > 0 ? rep : 1, {
    ...(env.dsn === undefined ? {} : { dsn: env.dsn }),
    baseUrl: env.baseUrl,
    model: env.model,
    temperature: env.temperature,
    reps: 1,
    fixtures: [fixture],
    log: (line) => console.log(line),
  });
  const results = await appendRun(record);
  console.log(
    `\n${record.mode} ${record.fixtureId} r${record.repetition}: ${record.stop} · in ${record.inputTokens} · out ${record.outputTokens} · wall ${record.wallMs}ms · failed tools ${record.failedTools} · matched ${record.matched}/${record.required}`,
  );
  console.log(`bench/results.json now holds ${results.runs.length} run(s)`);
  return record.failure === null ? 0 : 1;
}

async function commandAudit(args: readonly string[]): Promise<number> {
  const runId = flag(args, "--run");
  if (runId === undefined) {
    console.error("audit needs --run <runId>");
    return 2;
  }
  const items = await readLedger(runId);
  const rates = new Set<number | undefined>();
  for (const { op, attributes } of items) {
    const model = attributes["gen_ai.response.model"];
    if (op === "gen_ai.chat" && typeof model === "string") rates.add(priceFor(model)?.input);
  }
  const rate = rates.size === 0 ? priceFor()?.input : rates.size === 1 ? rates.values().next().value : undefined;
  const report = audit(items, rate === undefined ? null : rate / 1_000_000);
  console.log(report.text);
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "run":
      return commandRun(rest);
    case "bench":
      return commandBench(rest);
    case "cell":
      return commandCell(rest);
    case "audit":
      return commandAudit(rest);
    case "demo": {
      const path = await buildDemo();
      console.log(`wrote ${path}`);
      return 0;
    }
    case "summary": {
      const fixtures = loadFixturesFor(undefined);
      console.log(JSON.stringify({ fixtures: fixtures.length, ...summarize([]) }, null, 2));
      return 0;
    }
    default:
      console.error(usage());
      return 2;
  }
}

const exitCode = await main(process.argv.slice(2));
process.exit(exitCode);
