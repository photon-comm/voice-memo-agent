/**
 * A failure that may succeed if the same event is handled again later, such
 * as a network error or a 5xx from an API. The event stream keeps the event's
 * cursor and redelivers it after a backoff.
 */
export class RetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RetryableError";
  }
}

/** An HTTP call to a speech or model vendor that returned a non-success status. */
export class VendorHttpError extends Error {
  readonly vendor: string;
  readonly status: number;
  readonly detail: string;

  constructor(vendor: string, status: number, detail: string) {
    super(`${vendor} returned HTTP ${status}${detail ? `: ${detail}` : ""}`);
    this.name = "VendorHttpError";
    this.vendor = vendor;
    this.status = status;
    this.detail = detail;
  }
}

const MAX_DETAIL = 300;

/** Reads a short, single-line description of an error response body. */
export async function readErrorDetail(response: Response): Promise<string> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    return "";
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const detail = parsed.detail ?? parsed.message ?? parsed.error;
    if (typeof detail === "string") {
      text = detail;
    } else if (detail && typeof detail === "object") {
      const inner = detail as Record<string, unknown>;
      text = String(inner.message ?? inner.status ?? JSON.stringify(detail));
    }
  } catch {
    // Not JSON: keep the text.
  }
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL);
}
