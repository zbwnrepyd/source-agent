// Material identity and timeline, faithful to AIHOT's content/materials.ts but reduced to the parts the
// collector state machine needs. The DB revision/upsert, publication, provenance, and module-event side
// effects live in the engine, not here.
import { sha256 } from "../lib/ids.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { collapseWhitespace } from "../lib/text.ts";

export interface MediaItem {
  kind: "image" | "video";
  url: string;
  width?: number | null;
  height?: number | null;
  alt?: string | null;
  poster?: string | null;
}

export interface XPostData {
  tweetId: string;
  authorName: string;
  handle: string;
  avatarUrl?: string | null;
  text: string;
  quoted?: { authorName: string; handle: string; text: string; url: string; media?: MediaItem[] } | null;
  media?: MediaItem[];
  lang?: string | null;
  replyTo?: string | null;
}

export interface MaterialInput {
  sourceId: string;
  url: string;
  title: string;
  identityKey?: string;
  author?: string | null;
  language?: string | null;
  publishedAt?: Date | null;
  publicationTime?: string | null;
  sourceUpdatedAt?: Date | null;
  excerpt?: string | null;
  bodyHtml?: string | null;
  bodyText?: string | null;
  bodyStatus?: "pending" | "ok" | "unconfirmed" | "none";
  media?: MediaItem[];
  xPost?: XPostData | null;
  raw?: unknown;
  via: "fetch" | "ingest" | "import" | (string & {});
  discoveredAt?: Date;
  backfill?: string | null;
  id?: string;
}

export interface MaterialResult {
  articleId: string;
  created: boolean;
  revised: boolean;
  backfill: boolean;
  processingNeeded?: boolean;
}

export const STALE_ON_DISCOVERY_MS = 48 * 3600 * 1000;
export const FUTURE_TOLERANCE_MS = 3600 * 1000;
export const SCHEDULED_AHEAD_MS = 24 * 3600 * 1000;

const UNKNOWN_TIME = "unknown-publication-time";
const STALE = "stale-on-discovery";

export interface TimelineDecision {
  publishedAt: Date | null;
  timelineAt: Date;
  backfill: boolean;
  backfillReason: string | null;
}

/** A claimed date after the discovery instant is a mistake, not the future; drop it. */
export function decideTimeline(
  claimed: Date | null | undefined,
  discoveredAt: Date,
  explicitBackfill?: string | null,
  aheadMs = FUTURE_TOLERANCE_MS,
): TimelineDecision {
  let publishedAt = claimed ?? null;
  if (publishedAt && publishedAt.getTime() > discoveredAt.getTime() + aheadMs) publishedAt = null;
  const backfillReason = explicitBackfill ?? (!publishedAt ? UNKNOWN_TIME : discoveredAt.getTime() - publishedAt.getTime() > STALE_ON_DISCOVERY_MS ? STALE : null);
  const backfill = backfillReason !== null;
  return { publishedAt, backfill, backfillReason, timelineAt: backfill && publishedAt ? publishedAt : discoveredAt };
}

/** An explicit backfill reason is kept; the two implicit ones are not, so they read as "no reason". */
export const explicitBackfillReason = (reason: string | null): string | null =>
  reason === UNKNOWN_TIME || reason === STALE ? null : reason;

export function contentHash(c: { title: string; bodyText?: string | null; excerpt?: string | null }): string {
  return sha256([collapseWhitespace(c.title), collapseWhitespace(c.bodyText ?? ""), collapseWhitespace(c.excerpt ?? "")].join("\u0001"));
}

/** The stable identity a material holds: explicit key, X tweet id, normalized URL, else source+url+title hash. */
export function identityKeyFor(m: MaterialInput): string {
  return (
    m.identityKey ||
    (m.xPost?.tweetId ? `x:${m.xPost.tweetId}` : null) ||
    identityKeyForUrl(m.url) ||
    `src:${m.sourceId}:${sha256(`${m.url}\u0001${m.title}`).slice(0, 32)}`
  );
}
