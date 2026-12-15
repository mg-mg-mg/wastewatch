import { z } from "zod";

export type Message = { role: "system" | "user" | "assistant"; content: string };
export type Request = {
  baseUrl: string;
  model: string;
  temperature: number;
  messages: readonly Message[];
  maxTokens?: number;
  provider?: string;
};
export type Usage = { input: number; output: number };
export type Reply = { text: string; model: string; finishReason: string; usage: Usage | null };

const Completion = z.object({
  model: z.string().trim().min(1),
  choices: z
    .tuple([
      z.object({
        message: z.object({ content: z.string() }),
        finish_reason: z.string().trim().min(1),
      }),
    ])
    .rest(z.unknown()),
  usage: z
    .object({
      prompt_tokens: z.int().nonnegative(),
      completion_tokens: z.int().nonnegative(),
    })
    .nullish(),
});

type ErrorKind = "http" | "network" | "shape" | "aborted";

export class ModelError extends Error {
  override name = "ModelError";
  readonly kind: ErrorKind;
  readonly status?: number;

  constructor(kind: ErrorKind, message: string, status?: number) {
    super(message);
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export async function chatComplete(request: Request, signal: AbortSignal): Promise<Reply> {
  // max_tokens is passed only when a caller asks for it: the keyless default endpoint rejects it.
  const body = JSON.stringify({
    model: request.model,
    messages: request.messages,
    temperature: request.temperature,
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
  });
  const key = process.env.WASTEWATCH_API_KEY?.trim();
  const headers = {
    "Content-Type": "application/json",
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
  };

  let response: Response | undefined;
  let data: unknown;
  try {
    response = await fetch(`${request.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers,
      body,
      signal,
      redirect: "manual",
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300).replace(/\s+/gu, " ");
      throw new ModelError("http", `Model endpoint returned HTTP ${response.status}: ${detail}`, response.status);
    }
    data = await response.json();
  } catch (error) {
    if (error instanceof ModelError) throw error;
    if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new ModelError("aborted", "Model request was aborted", response?.status);
    }
    if (response && error instanceof SyntaxError) {
      throw new ModelError("shape", "Model response is not JSON", response.status);
    }
    throw new ModelError("network", "Model request failed", response?.status);
  }

  const parsed = Completion.safeParse(data);
  if (!parsed.success) {
    throw new ModelError("shape", "Model response has an invalid completion shape", response.status);
  }
  const {
    model,
    choices: [choice],
    usage,
  } = parsed.data;
  return {
    text: choice.message.content,
    model,
    finishReason: choice.finish_reason,
    usage: usage ? { input: usage.prompt_tokens, output: usage.completion_tokens } : null,
  };
}

/**
 * Keyless public endpoints pace anonymous callers (the default endpoint allows one reply every
 * 45 seconds per network). WASTEWATCH_MIN_INTERVAL_MS keeps the agent inside that window so a
 * benchmark measures the agent, not the endpoint's retry wall.
 */
let lastCallAt = 0;

function minIntervalMs(): number {
  const raw = Number(process.env["WASTEWATCH_MIN_INTERVAL_MS"] ?? "0");
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

async function pace(): Promise<void> {
  const interval = minIntervalMs();
  if (interval === 0) return;
  const wait = lastCallAt + interval - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastCallAt = Date.now();
}

export type RetryCounter = { retries: number };

/** One paced call with endpoint-level retries. The fixture 429 fault is a tool fault, not this. */
export async function chatWithRetry(
  request: Request,
  signal: AbortSignal,
  counter: RetryCounter = { retries: 0 },
  attempts = 3,
): Promise<Reply> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await pace();
      return await chatComplete(request, signal);
    } catch (error) {
      const status = error instanceof ModelError ? error.status : undefined;
      const retryable =
        error instanceof ModelError &&
        (error.kind === "network" ||
          (error.kind === "http" && (status === 402 || status === 429 || (status ?? 500) >= 500)));
      if (!retryable || attempt >= attempts) throw error;
      counter.retries += 1;
      const backoff = minIntervalMs() > 0 ? minIntervalMs() : 1000 * attempt;
      await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
}
