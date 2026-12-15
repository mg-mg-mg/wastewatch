import * as Sentry from "@sentry/bun";
import { ledgerTee } from "./ledger.ts";

type Options = {
  runId: string;
  dsn?: string;
  environment?: string;
  release?: string;
};

export function initSentry(options: Options): ReturnType<typeof Sentry.init> {
  const dsn = options.dsn?.trim();
  return Sentry.init({
    dsn: dsn || "https://local@wastewatch.invalid/1",
    tracesSampleRate: 1.0,
    // Keep Sentry trace and baggage headers off outbound requests, including model calls.
    tracePropagationTargets: [],
    environment: options.environment ?? "development",
    ...(options.release === undefined ? {} : { release: options.release }),
    transport: ledgerTee(options.runId, Boolean(dsn)),
  });
}
