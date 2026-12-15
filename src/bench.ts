import { mkdir } from "node:fs/promises";
import { z } from "zod";
import { join } from "node:path";
import { HARDENED, NAIVE } from "./agent/modes.ts";
import { runAgent } from "./agent/loop.ts";
import { chatWithRetry, type Message, type Request } from "./model/client.ts";
import { loadFixtures, type Fixture } from "./fixtures/index.ts";
import { audit } from "./audit/report.ts";
import { readLedger } from "./telemetry/ledger.ts";
import { initSentry } from "./telemetry/instrument.ts";
import type { Mode } from "./agent/tools.ts";
import * as Sentry from "@sentry/bun";

export type RunRecord = {
  runId: string;
  fixtureId: string;
  mode: Mode;
  repetition: number;
  startedAt: string;
  model: string;
  endpoint: string;
  temperature: number;
  stop: string;
  turns: number;
  chats: number;
  tools: number;
  failedTools: number;
  cacheHits: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  wallMs: number;
  p50ChatMs: number | null;
  p95ChatMs: number | null;
  estWastedTokens: number;
  matched: number;
  required: number;
  endpointRetries: number;
  failure: string | null;
  answer: string;
};

export type ModeSummary = {
  runs: number;
  medianInputTokens: number | null;
  medianOutputTokens: number | null;
  medianCostUsd: number | null;
  medianWallMs: number | null;
  p95ChatMs: number | null;
  totalFailedTools: number;
  totalCacheHits: number;
  medianTurns: number | null;
  medianMatched: number | null;
  medianWastedTokens: number | null;
};

export const ResultsSchema = z.object({
  generatedAt: z.string(),
  model: z.string(),
  endpoint: z.string(),
  temperature: z.number(),
  reps: z.number(),
  summary: z.record(
    z.string(),
    z.object({
      runs: z.number(),
      medianInputTokens: z.number().nullable(),
      medianOutputTokens: z.number().nullable(),
      medianCostUsd: z.number().nullable(),
      medianWallMs: z.number().nullable(),
      p95ChatMs: z.number().nullable(),
      totalFailedTools: z.number(),
      totalCacheHits: z.number(),
      medianTurns: z.number().nullable(),
      medianMatched: z.number().nullable(),
      medianWastedTokens: z.number().nullable(),
    }),
  ),
  runs: z.array(
    z.object({
      runId: z.string(),
      fixtureId: z.string(),
      mode: z.enum(["v0-naive", "v1-hardened"]),
      repetition: z.number(),
      startedAt: z.string(),
      model: z.string(),
      endpoint: z.string(),
      temperature: z.number(),
      stop: z.string(),
      turns: z.number(),
      chats: z.number(),
      tools: z.number(),
      failedTools: z.number(),
      cacheHits: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      costUsd: z.number().nullable(),
      wallMs: z.number(),
      p50ChatMs: z.number().nullable(),
      p95ChatMs: z.number().nullable(),
      estWastedTokens: z.number(),
      matched: z.number(),
      required: z.number(),
      endpointRetries: z.number(),
      failure: z.string().nullable(),
      answer: z.string(),
    }),
  ),
});

export type Results = {
  generatedAt: string;
  model: string;
  endpoint: string;
  temperature: number;
  reps: number;
  summary: Record<Mode, ModeSummary>;
  runs: RunRecord[];
};

export type BenchOptions = {
  dsn?: string;
  baseUrl: string;
  model: string;
  temperature: number;
  reps: number;
  fixtures: readonly Fixture[];
  log: (line: string) => void;
};

function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? null;
}

function median(values: readonly number[]): number | null {
  return percentile(values, 0.5);
}

function score(answer: string, fixture: Fixture): number {
  const normalized = answer.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
  return fixture.expected.mustInclude.filter((fact) =>
    normalized.includes(fact.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ")),
  ).length;
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/gu, "-");
}

export async function runOne(
  fixture: Fixture,
  mode: Mode,
  repetition: number,
  options: BenchOptions,
): Promise<RunRecord> {
  const runId = `${mode === "v0-naive" ? "v0" : "v1"}-${fixture.id}-r${repetition}-${stamp()}`;
  const startedAt = new Date().toISOString();
  await mkdir(join("runs", runId), { recursive: true });
  initSentry({
    runId,
    environment: "bench",
    release: "wastewatch@0.1.0",
    ...(options.dsn === undefined ? {} : { dsn: options.dsn }),
  });

  const chatMs: number[] = [];
  const counter = { retries: 0 };
  const chat = async (request: Request) => {
    const started = performance.now();
    try {
      return await chatWithRetry(request, AbortSignal.timeout(120_000), counter);
    } finally {
      chatMs.push(Math.round(performance.now() - started));
    }
  };

  const policy = mode === "v0-naive" ? NAIVE : HARDENED;
  const wallStart = performance.now();
  let record: RunRecord;
  try {
    const outcome = await runAgent(
      {
        runId,
        fixture,
        request: {
          baseUrl: options.baseUrl,
          model: options.model,
          temperature: options.temperature,
          messages: [] as Message[],
        },
        signal: AbortSignal.timeout(120_000),
      },
      policy,
      { chat },
    );
    const wallMs = Math.round(performance.now() - wallStart);
    await Sentry.flush(10_000);
    const items = await readLedger(runId);
    const report = audit(items);
    record = {
      runId,
      fixtureId: fixture.id,
      mode,
      repetition,
      startedAt,
      model: options.model,
      endpoint: options.baseUrl,
      temperature: options.temperature,
      stop: outcome.stop,
      turns: outcome.turns,
      chats: report.measured.chats,
      tools: report.measured.tools,
      failedTools: report.measured.failedTools,
      cacheHits: report.measured.cacheHits,
      inputTokens: report.measured.inputTokens,
      outputTokens: report.measured.outputTokens,
      costUsd: report.measured.costUsd,
      wallMs,
      p50ChatMs: median(chatMs),
      p95ChatMs: percentile(chatMs, 0.95),
      estWastedTokens: report.measured.estWastedTokens,
      matched: score(outcome.answer, fixture),
      required: fixture.expected.mustInclude.length,
      endpointRetries: counter.retries,
      failure: null,
      answer: outcome.answer,
    };
  } catch (error) {
    await Sentry.flush(5_000).catch(() => false);
    record = {
      runId,
      fixtureId: fixture.id,
      mode,
      repetition,
      startedAt,
      model: options.model,
      endpoint: options.baseUrl,
      temperature: options.temperature,
      stop: "error",
      turns: 0,
      chats: chatMs.length,
      tools: 0,
      failedTools: 0,
      cacheHits: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      wallMs: Math.round(performance.now() - wallStart),
      p50ChatMs: median(chatMs),
      p95ChatMs: percentile(chatMs, 0.95),
      estWastedTokens: 0,
      matched: 0,
      required: fixture.expected.mustInclude.length,
      endpointRetries: counter.retries,
      failure: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      answer: "",
    };
  }
  options.log(
    `${record.mode} ${record.fixtureId} r${repetition} · ${record.stop} · turns ${record.turns} · in ${record.inputTokens} · out ${record.outputTokens} · wall ${record.wallMs}ms · tools ${record.tools} (failed ${record.failedTools}) · matched ${record.matched}/${record.required}`,
  );
  return record;
}

/** Merge one run into bench/results.json without losing earlier cells. */
export async function appendRun(record: RunRecord): Promise<Results> {
  const path = join("bench", "results.json");
  const runs: RunRecord[] = [];
  const file = Bun.file(path);
  if (await file.exists()) {
    const parsed = ResultsSchema.safeParse(await file.json());
    if (parsed.success) {
      runs.push(
        ...parsed.data.runs.filter(
          (run) =>
            !(run.fixtureId === record.fixtureId && run.mode === record.mode && run.repetition === record.repetition),
        ),
      );
    }
  }
  runs.push(record);
  const results: Results = {
    generatedAt: new Date().toISOString(),
    model: record.model,
    endpoint: record.endpoint,
    temperature: record.temperature,
    reps: Math.max(...runs.map((run) => run.repetition)),
    summary: summarize(runs),
    runs,
  };
  await mkdir("bench", { recursive: true });
  await Bun.write(path, `${JSON.stringify(results, null, 2)}\n`);
  return results;
}

export function summarize(runs: readonly RunRecord[]): Record<Mode, ModeSummary> {
  const build = (mode: Mode): ModeSummary => {
    const group = runs.filter((run) => run.mode === mode);
    const chats = group.flatMap((run) => (run.p95ChatMs === null ? [] : [run.p95ChatMs]));
    return {
      runs: group.length,
      medianInputTokens: median(group.map((run) => run.inputTokens)),
      medianOutputTokens: median(group.map((run) => run.outputTokens)),
      medianCostUsd: median(group.filter((run) => run.costUsd !== null).map((run) => run.costUsd ?? 0)),
      medianWallMs: median(group.map((run) => run.wallMs)),
      p95ChatMs: percentile(chats, 0.95),
      totalFailedTools: group.reduce((sum, run) => sum + run.failedTools, 0),
      totalCacheHits: group.reduce((sum, run) => sum + run.cacheHits, 0),
      medianTurns: median(group.map((run) => run.turns)),
      medianMatched: median(group.map((run) => run.matched)),
      medianWastedTokens: median(group.map((run) => run.estWastedTokens)),
    };
  };
  return { "v0-naive": build("v0-naive"), "v1-hardened": build("v1-hardened") };
}

export async function bench(options: BenchOptions): Promise<Results> {
  const runs: RunRecord[] = [];
  for (const fixture of options.fixtures) {
    for (const mode of ["v0-naive", "v1-hardened"] as const) {
      for (let repetition = 1; repetition <= options.reps; repetition += 1) {
        runs.push(await runOne(fixture, mode, repetition, options));
      }
    }
  }
  const results: Results = {
    generatedAt: new Date().toISOString(),
    model: options.model,
    endpoint: options.baseUrl,
    temperature: options.temperature,
    reps: options.reps,
    summary: summarize(runs),
    runs,
  };
  await mkdir("bench", { recursive: true });
  await Bun.write(join("bench", "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  return results;
}

export function loadFixturesFor(selector: string | undefined): Fixture[] {
  const fixtures = loadFixtures();
  if (selector === undefined || selector === "all") return fixtures;
  const chosen = fixtures.filter((fixture) => fixture.id === selector);
  if (chosen.length === 0) throw new Error(`Unknown fixture ${selector}`);
  return chosen;
}
