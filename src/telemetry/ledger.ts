import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { makeFetchTransport, type BunOptions } from "@sentry/bun";
import { z } from "zod";

export type Factory = NonNullable<BunOptions["transport"]>;

function runDirectory(runId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(runId)) throw new Error("Invalid run ID");
  return resolve("runs", runId);
}

export function ledgerTee(runId: string, dsnConfigured: boolean): Factory {
  const directory = runDirectory(runId);
  const path = join(directory, "ledger.jsonl");

  return (options) => {
    const downstream = dsnConfigured ? makeFetchTransport(options) : null;
    let pending = Promise.resolve();
    let writeFailed = false;

    return {
      async send(envelope) {
        const write = pending.then(async () => {
          // The SDK transport receives the parsed envelope and its newline-delimited headers as tuples.
          const [envelopeHeader, envelopeItems] = envelope;
          const items = envelopeItems.map(([{ type }, payload]) => ({
            type,
            payload: payload instanceof Uint8Array ? Array.from(payload) : payload,
          }));
          const row = JSON.stringify({ sentAt: new Date().toISOString(), envelopeHeader, items });
          await mkdir(directory, { recursive: true, mode: 0o700 });
          await appendFile(path, `${row}\n`, { mode: 0o600 });
        });
        pending = write.catch(() => {
          writeFailed = true;
        });
        const [result] = await Promise.all([downstream?.send(envelope) ?? { statusCode: 200 }, write]);
        return result;
      },
      async flush(timeout) {
        const drained = Promise.all([pending, downstream?.flush(timeout) ?? true]).then(
          ([, sent]) => sent && !writeFailed,
        );
        if (timeout === undefined || timeout <= 0) return drained;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            drained,
            new Promise<false>((done) => {
              timer = setTimeout(() => done(false), timeout);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      },
    };
  };
}

const Entry = z.object({
  sentAt: z.iso.datetime({ offset: true }),
  envelopeHeader: z.record(z.string(), z.unknown()),
  items: z.array(z.object({ type: z.string(), payload: z.json() })),
});

const SpanFields = z.object({
  span_id: z.string().min(1),
  parent_span_id: z.string().nullish(),
  trace_id: z.string().min(1),
  op: z.string().optional(),
  status: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});
const Span = SpanFields.extend({
  name: z.string().optional(),
  description: z.string().optional(),
  start_timestamp: z.number(),
}).and(z.union([z.object({ end_timestamp: z.number() }), z.object({ timestamp: z.number() })]));
const Container = z.object({ items: z.array(z.unknown()) });
const Transaction = z.object({
  transaction: z.string().optional(),
  start_timestamp: z.number().optional(),
  timestamp: z.number().optional(),
  contexts: z.object({ trace: SpanFields }).optional(),
  spans: z.array(z.unknown()).optional(),
});
const Attribute = z.object({ value: z.unknown() });
type Primitive = string | number | boolean | null;

export type Item = {
  span_id: string;
  parent_span_id?: string;
  trace_id: string;
  op: string;
  name: string;
  start_timestamp: number;
  end_timestamp: number;
  status: string | null;
  attributes: Record<string, Primitive>;
};

function normalize(raw: unknown): Item {
  const span = Span.parse(raw);
  const attributes: Item["attributes"] = Object.create(null);
  for (const [key, rawValue] of Object.entries({ ...span.data, ...span.attributes })) {
    const wrapped = Attribute.safeParse(rawValue);
    const value = wrapped.success ? wrapped.data.value : rawValue;
    if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      attributes[key] = value;
    }
  }
  const op = attributes["sentry.op"];
  return {
    span_id: span.span_id,
    ...(span.parent_span_id === null || span.parent_span_id === undefined
      ? {}
      : { parent_span_id: span.parent_span_id }),
    trace_id: span.trace_id,
    op: typeof op === "string" ? op : (span.op ?? ""),
    name: span.name ?? span.description ?? "",
    start_timestamp: span.start_timestamp,
    end_timestamp: "end_timestamp" in span ? span.end_timestamp : span.timestamp,
    status: span.status ?? null,
    attributes,
  };
}

export async function readLedger(runId: string): Promise<readonly Item[]> {
  const contents = await readFile(join(runDirectory(runId), "ledger.jsonl"), "utf8");
  const spans = new Map<string, Item>();
  for (const [index, line] of contents.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      const { items } = Entry.parse(JSON.parse(line));
      for (const { type, payload } of items) {
        if (type !== "span" && type !== "transaction") continue;
        const data: unknown = typeof payload === "string" ? JSON.parse(payload) : payload;
        let rawSpans: unknown[];
        if (type === "span") {
          const container = Container.safeParse(data);
          rawSpans = container.success ? container.data.items : [data];
        } else {
          const transaction = Transaction.parse(data);
          rawSpans = [...(transaction.spans ?? [])];
          if (
            transaction.contexts &&
            transaction.start_timestamp !== undefined &&
            transaction.timestamp !== undefined
          ) {
            rawSpans.unshift({
              ...transaction.contexts.trace,
              name: transaction.transaction,
              start_timestamp: transaction.start_timestamp,
              timestamp: transaction.timestamp,
            });
          }
        }
        for (const raw of rawSpans) {
          const span = normalize(raw);
          const key = `${span.trace_id}/${span.span_id}`;
          if (!spans.has(key)) spans.set(key, span);
        }
      }
    } catch (cause) {
      throw new Error(`Invalid ledger row ${index + 1}`, { cause });
    }
  }
  return [...spans.values()];
}
