export interface ParsedRpcError {
  ok: false;
  status?: number;
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
  retryAfterSeconds?: number;
  data?: unknown;
}

export interface ParsedRpcSuccess<TData> {
  ok: true;
  message?: string;
  data: TData;
}

export type ParsedRpcResult<TData> =
  | ParsedRpcSuccess<TData>
  | ParsedRpcError;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractRetryAfterFromHint(hint: unknown): number | undefined {
  if (typeof hint !== "string") {
    return undefined;
  }
  const match = hint.match(/retry after (\d+)\s*seconds?/i);
  if (!match?.[1]) {
    return undefined;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Unwraps structured JSONB RPC envelopes consistently across both HTTP 2xx (`data`)
 * and HTTP 4xx/429 (`error`, populated by `@supabase/postgrest-js` on `!res.ok`).
 */
export function parseRpcEnvelope<TData>(
  data: unknown,
  error: unknown
): ParsedRpcResult<TData> {
  const errObj = asRecord(error);
  if (errObj) {
    const retryAfterSeconds =
      typeof errObj.retry_after_seconds === "number"
        ? errObj.retry_after_seconds
        : extractRetryAfterFromHint(errObj.hint);
    return {
      ok: false,
      status: typeof errObj.status === "number" ? errObj.status : undefined,
      code: typeof errObj.code === "string" ? errObj.code : undefined,
      message: typeof errObj.message === "string" ? errObj.message : undefined,
      details: typeof errObj.details === "string" ? errObj.details : undefined,
      hint: typeof errObj.hint === "string" ? errObj.hint : undefined,
      retryAfterSeconds,
      data:
        errObj.data !== undefined && errObj.data !== null
          ? errObj.data
          : undefined,
    };
  }

  const dataObj = asRecord(data);
  if (dataObj && typeof dataObj.ok === "boolean") {
    if (dataObj.ok && dataObj.data !== null && dataObj.data !== undefined) {
      return {
        ok: true,
        message:
          typeof dataObj.message === "string" ? dataObj.message : undefined,
        data: dataObj.data as TData,
      };
    }

    return {
      ok: false,
      status: typeof dataObj.status === "number" ? dataObj.status : undefined,
      code: typeof dataObj.code === "string" ? dataObj.code : undefined,
      message:
        typeof dataObj.message === "string" ? dataObj.message : undefined,
      retryAfterSeconds:
        typeof dataObj.retry_after_seconds === "number"
          ? dataObj.retry_after_seconds
          : undefined,
      data:
        dataObj.data !== undefined && dataObj.data !== null
          ? dataObj.data
          : undefined,
    };
  }

  return {
    ok: false,
    code: "INVALID_RESPONSE",
  };
}

export function isRateLimitedError(
  error:
    | {
        status?: number;
        code?: string;
        message?: string;
        details?: string;
      }
    | null
    | undefined
): boolean {
  if (!error) {
    return false;
  }
  if (
    error.status === 429 ||
    error.code === "RATE_LIMITED" ||
    error.code === "PT429" ||
    error.code === "P0429"
  ) {
    return true;
  }
  const text = `${error.message ?? ""} ${error.details ?? ""}`.toLowerCase();
  return (
    text.includes("rate limit") ||
    text.includes("too many attempts") ||
    text.includes("too many requests") ||
    text.includes("too many workspace slug") ||
    text.includes("too many invitation")
  );
}
