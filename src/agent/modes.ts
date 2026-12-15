import type { Mode, ModePolicy } from "./tools.ts";

/**
 * v0-naive is the agent as it was first written: every turn resends the full history,
 * every tool call runs again, a rejected call is retried unchanged, and nothing stops a run.
 */
export const NAIVE: ModePolicy = {
  mode: "v0-naive",
  cache: false,
  invalidArgs: "repeat",
  stopAtSameFailure: 5,
  independentCalls: "serial",
  maxTurns: null,
  maxInputTokens: null,
  retries429: 5,
  delayMs429: 0,
  exhausted429: "error",
};

/**
 * v1-hardened is what the audit recommended: reuse results, repair a rejected call once,
 * stop a repeated failure, run independent tools together, and cap turns and input tokens.
 */
export const HARDENED: ModePolicy = {
  mode: "v1-hardened",
  cache: true,
  invalidArgs: "repair",
  stopAtSameFailure: 2,
  independentCalls: "parallel",
  maxTurns: 8,
  maxInputTokens: 60_000,
  retries429: 1,
  delayMs429: 500,
  exhausted429: "cache-or-summary",
};

export const POLICIES: Readonly<Record<Mode, ModePolicy>> = {
  "v0-naive": NAIVE,
  "v1-hardened": HARDENED,
};
