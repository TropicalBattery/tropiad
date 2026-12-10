// Server-safe transient connectivity helpers for Supabase and external HTTP calls.

const TRANSIENT_ERROR_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "ABORT_ERR",
]);

const TRANSIENT_MESSAGE_PATTERNS = [
  "fetch failed",
  "connect timeout",
  "und_err_connect_timeout",
  "und_err_headers_timeout",
  "und_err_body_timeout",
  "und_err_socket",
  "socket hang up",
  "network error",
  "network timeout",
  "econnreset",
  "econnrefused",
  "etimedout",
  "eai_again",
  "bad gateway",
  "service unavailable",
  "gateway timeout",
  "cloudflare",
  "522",
  "524",
];

function extractErrorChain(error: unknown, maxDepth = 5): unknown[] {
  const chain: unknown[] = [];
  let current: unknown = error;
  let depth = 0;
  while (current && depth < maxDepth) {
    chain.push(current);
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
      depth += 1;
    } else {
      break;
    }
  }
  return chain;
}

export function isTransientNetworkError(error: unknown): boolean {
  if (!error) return false;

  for (const item of extractErrorChain(error)) {
    if (typeof item === "string") {
      const lower = item.toLowerCase();
      if (TRANSIENT_MESSAGE_PATTERNS.some((p) => lower.includes(p))) {
        return true;
      }
      continue;
    }

    if (typeof item !== "object") continue;

    const record = item as {
      name?: unknown;
      code?: unknown;
      status?: unknown;
      message?: unknown;
      details?: unknown;
      hint?: unknown;
    };

    if (
      typeof record.name === "string" &&
      (record.name === "AuthRetryableFetchError" ||
        record.name === "ConnectTimeoutError" ||
        record.name === "AbortError")
    ) {
      return true;
    }

    if (
      typeof record.code === "string" &&
      TRANSIENT_ERROR_CODES.has(record.code.toUpperCase())
    ) {
      return true;
    }

    if (
      typeof record.status === "number" &&
      (record.status === 408 ||
        record.status === 429 ||
        record.status === 502 ||
        record.status === 503 ||
        record.status === 504 ||
        record.status === 522 ||
        record.status === 524)
    ) {
      return true;
    }

    const combined = [record.message, record.details, record.hint]
      .filter((v): v is string => typeof v === "string")
      .join(" ")
      .toLowerCase();

    if (
      combined &&
      TRANSIENT_MESSAGE_PATTERNS.some((pattern) => combined.includes(pattern))
    ) {
      return true;
    }
  }

  return false;
}

export function isTransientSupabaseResultError(
  error:
    | {
        message?: string;
        details?: string;
        hint?: string;
        code?: string;
        status?: number;
      }
    | null
    | undefined
): boolean {
  if (!error) return false;
  return isTransientNetworkError(error);
}

/**
 * Detect whether a failed provider request (e.g. Claude) may have reached the
 * provider and begun generating tokens before timing out or disconnecting.
 */
export function isUncertainProviderOutcomeError(error: unknown): boolean {
  if (!error) return false;
  if (isTransientNetworkError(error)) return true;

  const text = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    text.includes("timeout") ||
    text.includes("timed out") ||
    text.includes("aborted") ||
    text.includes("connection") ||
    text.includes("socket") ||
    text.includes("premature close")
  );
}

export type TransientRetryOptions = {
  label?: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Bounded exponential-backoff retry strictly for safe-to-retry reads and
 * idempotent state writes (never wrap paid AI provider calls).
 */
export async function withTransientRetry<T>(
  operation: () => Promise<T>,
  options: TransientRetryOptions = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2_000);
  const shouldRetry = options.shouldRetry ?? isTransientNetworkError;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !shouldRetry(error)) {
        throw error;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      if (options.label) {
        console.warn(
          `[resilience] Transient failure in ${options.label} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms:`,
          error instanceof Error ? error.message : String(error)
        );
      }
      await sleep(delayMs);
    }
  }

  throw lastError;
}

/**
 * Retry a Supabase query returning `{ data, error }` when `error` represents a
 * transient network / gateway failure.
 */
export async function withSupabaseTransientRetry<
  T extends { error: { message?: string; details?: string; hint?: string; code?: string; status?: number } | null },
>(
  operation: () => Promise<T>,
  options: Omit<TransientRetryOptions, "shouldRetry"> = {}
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2_000);
  const sleep = options.sleep ?? defaultSleep;

  let lastResult: T | undefined;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await operation();
      lastResult = result;
      if (!result.error || !isTransientSupabaseResultError(result.error)) {
        return result;
      }
      if (attempt >= maxAttempts) {
        return result;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      if (options.label) {
        console.warn(
          `[resilience] Transient Supabase result error in ${options.label} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms:`,
          result.error.message
        );
      }
      await sleep(delayMs);
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientNetworkError(error)) {
        throw error;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      if (options.label) {
        console.warn(
          `[resilience] Transient Supabase exception in ${options.label} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms:`,
          error instanceof Error ? error.message : String(error)
        );
      }
      await sleep(delayMs);
    }
  }

  if (lastResult) return lastResult;
  throw lastError;
}
