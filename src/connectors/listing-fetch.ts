// Free listing reads: one retry for transient transport/upstream failures within the original deadline.
import { setTimeout } from "node:timers/promises";
import { guardedFetch, type GuardedFetchOptions, type GuardedResponse } from "../lib/http-fetch.ts";

const RETRY_DELAY_MS = 1000;
const TRANSIENT_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

export class ListingTransportError extends Error {
  constructor(code: string, cause: unknown) {
    super(`Listing request failed (${code})`, { cause });
    this.name = "ListingTransportError";
  }
}

function transientTransportCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return;
  if (error.name === "TimeoutError") return "ETIMEDOUT";
  const code = (error as NodeJS.ErrnoException).code;
  if (code && TRANSIENT_CODES.has(code)) return code;
  if (error instanceof AggregateError) {
    const codes = error.errors.map(transientTransportCode);
    if (!codes.length || codes.some((entry) => !entry)) return;
    return codes.every((entry) => entry === codes[0]) ? codes[0] : "MULTIPLE_TRANSIENT_ERRORS";
  }
  return transientTransportCode(error.cause);
}

function youtubeFeed(input: string): boolean {
  const url = new URL(input);
  return url.protocol === "https:" && ["youtube.com", "www.youtube.com"].includes(url.hostname)
    && url.pathname === "/feeds/videos.xml" && /^UC[\w-]{22}$/.test(url.searchParams.get("channel_id") ?? "");
}

function transientResponse(input: string, res: GuardedResponse): boolean {
  // A working YouTube channel feed can intermittently return 404. Other missing URLs stay errors.
  return [500, 502, 503, 504].includes(res.status) || res.status === 404 && youtubeFeed(input) && youtubeFeed(res.url);
}

export async function fetchListing(input: string, opts: GuardedFetchOptions = {}): Promise<GuardedResponse> {
  const repeatable = (opts.method ?? "GET").toUpperCase() === "GET" && opts.body === undefined;
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  for (let attempt = 0; ; attempt++) {
    const canRetry = () => repeatable && attempt === 0 && deadline - Date.now() > RETRY_DELAY_MS;
    try {
      const res = await guardedFetch(input, { ...opts, timeoutMs: Math.max(1, deadline - Date.now()) });
      if (!canRetry() || !transientResponse(input, res)) return res;
    } catch (error) {
      const code = repeatable ? transientTransportCode(error) : undefined;
      if (!code) throw error;
      if (!canRetry()) throw new ListingTransportError(code, error);
    }
    await setTimeout(RETRY_DELAY_MS);
  }
}
