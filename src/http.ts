import { RetryableError, readErrorDetail, VendorHttpError } from "./errors.ts";

export type FetchFn = typeof globalThis.fetch;

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export interface VendorRequest {
  vendor: string;
  url: string;
  init: RequestInit;
  timeoutMs: number;
  fetch?: FetchFn;
  /** Attempts in total, counting the first. */
  attempts?: number;
  retryDelayMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Calls a vendor API with a per-attempt timeout, and tries again once on a
 * network error, a timeout, 408, 425, 429 or a 5xx. Throws VendorHttpError
 * for any other non-success status.
 */
export async function vendorFetch(request: VendorRequest): Promise<Response> {
  const fetchFn = request.fetch ?? globalThis.fetch;
  const attempts = request.attempts ?? 2;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchFn(request.url, { ...request.init, signal: AbortSignal.timeout(request.timeoutMs) });
    } catch (error) {
      lastError = new RetryableError(`${request.vendor} request failed: ${(error as Error).message}`, {
        cause: error,
      });
      if (attempt < attempts) {
        await sleep(request.retryDelayMs ?? 1000);
        continue;
      }
      throw lastError;
    }
    if (response.ok) {
      return response;
    }
    const error = new VendorHttpError(request.vendor, response.status, await readErrorDetail(response));
    if (RETRYABLE_STATUSES.has(response.status) && attempt < attempts) {
      lastError = error;
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : null;
      await sleep(delay ?? request.retryDelayMs ?? 1000);
      continue;
    }
    throw error;
  }
  throw lastError;
}

export async function readAudio(response: Response, vendor: string): Promise<Uint8Array> {
  const audio = new Uint8Array(await response.arrayBuffer());
  if (audio.byteLength === 0) {
    throw new VendorHttpError(vendor, response.status, "the response held no audio");
  }
  return audio;
}
