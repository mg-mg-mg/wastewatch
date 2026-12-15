import { mkdir } from "node:fs/promises";
import { z } from "zod";
import { join } from "node:path";
import { HARDENED, NAIVE } from "./agent/modes.ts";
import { runAgent, type Outcome } from "./agent/loop.ts";
import { chatComplete, ModelError } from "./model/client.ts";
import { loadFixtures, type Fixture } from "./fixtures/index.ts";
import { audit } from "./audit/report.ts";
import { readLedger } from "./telemetry/ledger.ts";
import { initSentry } from "./telemetry/instrument.ts";
import type { Mode } from "./agent/tools.ts";
import * as Sentry from "@sentry/bun";

function endpointOrigin(baseUrl: string): string {
  const url = URL.parse(baseUrl);
  return url?.protocol === "http:" || url?.protocol === "https:" ? url.origin : "unknown";
}

function endpointFingerprint(baseUrl: string): string {
  return Bun.CryptoHasher.hash("sha256", baseUrl.replace(/\/+$/u, ""), "hex");
}

const RunSchema = z
  .object({
    runId: z.string(),
    fixtureId: z.string(),
    mode: z.enum(["v0-naive", "v1-hardened"]),
    repetition: z.number(),
    startedAt: z.string(),
    model: z.string(),
    endpoint: z.string().transform(endpointOrigin),
    endpointFingerprint: z.string().optional(),
    temperature: z.number(),
    stop: z.string(),
    sent: z.boolean().default(false),
    completed: z.boolean().optional(),
    turns: z.number(),
    chats: z.number(),
    chatsWithUsage: z.int().nonnegative().default(0),
    tools: z.number(),
    failedTools: z.number(),
    cacheHits: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costUsd: z.number().nullable(),
    wallMs: z.number(),
    chatDurationsMs: z.array(z.number().nonnegative()).default([]),
    p50ChatMs: z.number().nullable(),
    p95ChatMs: z.number().nullable(),
    estWastedTokens: z.number(),
    matched: z.number(),
    required: z.number(),
    endpointRetries: z.number(),
    failure: z
      .string()
      .nullable()
      .transform((failure) =>
        failure === null ||
        /^(?:ModelError (?:http [1-5][0-9]{2}|http|network|shape|aborted)|Ledger unavailable)$/u.test(failure)
          ? failure
          : "Run failed",
      ),
    answer: z.string(),
  })
  .transform((run) => ({ ...run, completed: run.completed ?? (run.stop === "final" && run.failure === null) }));

export type RunRecord = z.infer<typeof RunSchema>;

export type ModeSummary = {
  runs: number;
  evidenceRuns: number;
  meteredRuns: number;
  failedRuns: number;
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

export const ResultsSchema = z
  .object({
    generatedAt: z.string(),
    model: z.string(),
    endpoint: z.string(),
    endpointFingerprint: z.string().optional(),
    temperature: z.number(),
    reps: z.number(),
    runs: z.array(RunSchema),
  })
  .transform((results) => ({
    ...results,
    endpoint: endpointOrigin(results.endpoint),
    endpointFingerprint: results.endpointFingerprint ?? endpointFingerprint(results.endpoint),
    summary: summarize(results.runs),
  }));

export type Results = z.infer<typeof ResultsSchema>;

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
  await Sentry.close(10_000);
  initSentry({
    runId,
    environment: "bench",
    release: "wastewatch@0.1.0",
    ...(options.dsn === undefined ? {} : { dsn: options.dsn }),
  });

  const policy = mode === "v0-naive" ? NAIVE : HARDENED;
  const wallStart = performance.now();
  const timeoutMs = Number(process.env.WASTEWATCH_RUN_TIMEOUT_MS);
  const signal = AbortSignal.timeout(
    Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647 ? timeoutMs : 300_000,
  );
  let outcome: Outcome | undefined;
  let failure: string | null = null;
  try {
    outcome = await runAgent(
      {
        runId,
        fixture,
        request: {
          baseUrl: options.baseUrl,
          model: options.model,
          temperature: options.temperature,
          messages: [],
        },
        signal,
      },
      policy,
      {
        chat: (request, runSignal) => chatComplete(request, AbortSignal.any([runSignal, AbortSignal.timeout(120_000)])),
      },
    );
  } catch (error) {
    failure = signal.aborted
      ? "ModelError aborted"
      : error instanceof ModelError
        ? `ModelError ${error.kind}${error.kind === "http" && error.status !== undefined ? ` ${error.status}` : ""}`
        : "Run failed";
  }
  const wallMs = Math.round(performance.now() - wallStart);
  const sent = await Sentry.flush(10_000).catch(() => false);
  const items = await readLedger(runId).catch(() => {
    failure ??= "Ledger unavailable";
    return [];
  });
  const chats = items.filter(({ op }) => op === "gen_ai.chat");
  const chatDurationsMs = chats.map(({ start_timestamp, end_timestamp }) => (end_timestamp - start_timestamp) * 1000);
  const { measured } = audit(items);
  const record: RunRecord = {
    runId,
    fixtureId: fixture.id,
    mode,
    repetition,
    startedAt,
    model: options.model,
    endpoint: endpointOrigin(options.baseUrl),
    endpointFingerprint: endpointFingerprint(options.baseUrl),
    temperature: options.temperature,
    stop: failure === null ? (outcome?.stop ?? "error") : "error",
    completed: outcome?.stop === "final" && failure === null,
    sent,
    turns: outcome?.turns ?? new Set(chats.map(({ attributes }) => attributes["wastewatch.turn"])).size,
    chats: measured.chats,
    chatsWithUsage: measured.chatsWithUsage,
    tools: measured.tools,
    failedTools: measured.failedTools,
    cacheHits: measured.cacheHits,
    inputTokens: measured.inputTokens,
    outputTokens: measured.outputTokens,
    costUsd: measured.costUsd,
    wallMs,
    chatDurationsMs,
    p50ChatMs: median(chatDurationsMs),
    p95ChatMs: percentile(chatDurationsMs, 0.95),
    estWastedTokens: measured.estWastedTokens,
    matched: outcome === undefined ? 0 : score(outcome.answer, fixture),
    required: fixture.expected.mustInclude.length,
    endpointRetries:
      outcome?.retries ??
      chats.filter(({ attributes }) => {
        const attempt = attributes["wastewatch.attempt"];
        return typeof attempt === "number" && attempt > 1;
      }).length,
    failure,
    answer: outcome?.answer ?? "",
  };
  options.log(
    `${record.mode} ${record.fixtureId} r${repetition} · ${record.stop} · turns ${record.turns} · in ${record.inputTokens} · out ${record.outputTokens} · wall ${record.wallMs}ms · tools ${record.tools} (failed ${record.failedTools}) · matched ${record.matched}/${record.required}`,
  );
  return record;
}

/** Merge one run into bench/results.json without losing earlier cells. */
export async function appendRun(input: RunRecord): Promise<Results> {
  const record = RunSchema.parse(input);
  const fingerprint = record.endpointFingerprint ?? endpointFingerprint(input.endpoint);
  const path = join("bench", "results.json");
  const runs: RunRecord[] = [];
  const file = Bun.file(path);
  if (await file.exists()) {
    const previous = ResultsSchema.parse(await file.json());
    if (
      previous.model !== record.model ||
      previous.endpoint !== record.endpoint ||
      previous.endpointFingerprint !== fingerprint ||
      previous.temperature !== record.temperature
    ) {
      throw new Error(
        "Benchmark configuration differs in model, endpoint, or temperature. Delete bench/results.json to use a new configuration.",
      );
    }
    runs.push(
      ...previous.runs.filter(
        (run) =>
          !(run.fixtureId === record.fixtureId && run.mode === record.mode && run.repetition === record.repetition),
      ),
    );
  }
  runs.push(record);
  const results: Results = {
    generatedAt: new Date().toISOString(),
    model: record.model,
    endpoint: record.endpoint,
    endpointFingerprint: fingerprint,
    temperature: record.temperature,
    reps: Math.max(...runs.map((run) => run.repetition)),
    summary: summarize(runs),
    runs,
  };
  await mkdir("bench", { recursive: true });
  await Bun.write(path, `${JSON.stringify(results, null, 2)}\n`);
  return results;
}

export function isMeteredRun(run: RunRecord): boolean {
  return run.completed && run.sent && run.chats > 0 && run.chatsWithUsage === run.chats;
}

export function summarize(runs: readonly RunRecord[]): Record<Mode, ModeSummary> {
  const build = (mode: Mode): ModeSummary => {
    const modeRuns = runs.filter((run) => run.mode === mode);
    const group = modeRuns.filter((run) => run.completed && run.sent);
    const metered = modeRuns.filter(isMeteredRun);
    return {
      runs: modeRuns.length,
      evidenceRuns: group.length,
      meteredRuns: metered.length,
      failedRuns: modeRuns.filter((run) => !run.completed).length,
      medianInputTokens: median(metered.map((run) => run.inputTokens)),
      medianOutputTokens: median(group.map((run) => run.outputTokens)),
      medianCostUsd: median(metered.flatMap((run) => (run.costUsd === null ? [] : [run.costUsd]))),
      medianWallMs: median(group.map((run) => run.wallMs)),
      p95ChatMs: percentile(
        group.flatMap((run) => run.chatDurationsMs),
        0.95,
      ),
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
    endpoint: endpointOrigin(options.baseUrl),
    endpointFingerprint: endpointFingerprint(options.baseUrl),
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
