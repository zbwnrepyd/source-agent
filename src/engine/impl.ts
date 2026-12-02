// 采集引擎：Connector catalog 之上的采集状态机 + 门面实现。
//
// 忠实重建 AIHOT collect.ts 的护城河：dedup identity + cursor（失败不推进位置）+
// 首次导入回填上限 + admission 时间窗 + 详情页补日期/标题/正文 + 失败退避
// retryWait + 付费预算熔断（BudgetExceededError 不算源失败）。去掉 AIHOT 的
// fetch_runs 表 / X 分片 / 后台内容队列 queueProcessing / fillScheduledPublications /
// adaptIntervals；保留读取器给出的正文，并复用元数据详情请求补正文，不保证全文齐全。
//
// 对外只暴露 Collector 门面；HTTP / MCP / console 三层都只调它。

import { sql, type Tx } from "../db.ts";
import { newArticleId, sha256 } from "../lib/ids.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { identityKeyFor, FUTURE_TOLERANCE_MS, STALE_ON_DISCOVERY_MS } from "../content/materials.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { HttpStatusError } from "../lib/http-fetch.ts";
import { BudgetExceededError, completeReceipt } from "../providers/receipts.ts";
import { fetchDetail, isCallToActionTitle, needsTitle, type DetailNeed } from "../connectors/web-list.ts";
import { ListingTransportError } from "../connectors/listing-fetch.ts";
import { unsupportedConfig, UnsupportedConfig } from "../connectors/config-keys.ts";
import { admitListing, filterPublicationWindow } from "../connectors/filters.ts";
import { readsWhole } from "../connectors/uses.ts";
import { getConnector } from "./catalog.ts";
import { CollectorError } from "./errors.ts";
import { sourceInputSchema, externalItemsSchema, listItemsQuerySchema } from "../contracts/inputs.ts";
import type { ZodType } from "zod";
import type { Collector, SourceInput, PreviewResult, CollectRunSummary, SourceHealth, ListItemsQuery, ListItemsResult, ExternalItemInput, IngestResult } from "./collector.ts";
import type { SourceRecord, Candidate } from "../contracts/connector.ts";
import type { Item } from "../contracts/item.ts";
import type { SourceRow, Candidate as RawCandidate } from "../connectors/types.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
// HTTP、MCP 和调度器会创建不同的 Collector；互斥范围必须是整个单进程服务。
const collecting = new Set<string>();

async function mutateSource<T>(id: string, action: () => Promise<T>): Promise<T> {
  if (collecting.has(id)) throw new CollectorError(409, "source is busy; retry after the current operation");
  collecting.add(id);
  try { return await action(); }
  finally { collecting.delete(id); }
}

const compareKeys = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function validateInput<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new CollectorError(400, issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "invalid input");
}

// —— 内部类型 ——

type CollectionCandidate = RawCandidate & { detailRules?: string };

interface StoredDetail {
  identity_key: string;
  source_id: string;
  title: string | null;
  published_at: Date | null;
  summary: string | null;
  body: string | null;
  rules: string | null;
}

type DatedOut = Record<string, [listed: string | null, found: string | null, checkedAt: number | null]>;
type Retries = Record<string, [failures: number, at: string]>;

interface DetailReads {
  attempts: number;
  after?: string;
  pending: number;
  failures: Array<{ url: string; error: string }>;
  refused: Array<{ url: string; error: string }>;
  listed: Map<string, DatedOut[string]>;
  retries: Retries;
}

interface StoredResult {
  created: number;
  duplicated: number;
}

// —— 常量与纯函数（照搬 collect.ts）——

const detailRulesOf = (source: SourceRow) => (source.config.detail ? sha256(JSON.stringify(source.config.detail)) : null);
const currentDateRead = (read: DatedOut[string]) => read[1] === null || read[2] === null || read[2] > Date.now() - DAY_MS;
const retryWait = (failures: number) => (failures < 3 ? 0 : Math.min(24 * HOUR_MS, HOUR_MS * 2 ** (failures - 3)));

// —— 边界转换 ——

function toSourceRow(record: SourceRecord): SourceRow {
  let cursor: Record<string, unknown> | null = null;
  if (record.cursor) {
    try {
      cursor = JSON.parse(record.cursor) as Record<string, unknown>;
    } catch {
      cursor = null;
    }
  }
  return {
    id: record.id,
    name: record.name,
    kind: record.kind as SourceRow["kind"],
    config: record.config as Record<string, unknown>,
    tier: record.tier ?? "",
    participation_mode: "isolated",
    uses: [],
    interval_minutes: record.intervalMinutes,
    enabled: record.enabled,
    cursor,
    fail_count: record.failCount,
  };
}

function toRecord(row: Record<string, unknown>): SourceRecord {
  return {
    id: row.id as string,
    name: row.name as string,
    kind: row.kind as string,
    config: (row.config ?? {}) as Record<string, unknown>,
    meta: (row.meta ?? {}) as Record<string, unknown>,
    tier: (row.tier ?? null) as string | null,
    intervalMinutes: Number(row.interval_minutes ?? 60),
    enabled: Boolean(row.enabled),
    cursor: (row.cursor ?? null) as string | null,
    failCount: Number(row.fail_count ?? 0),
    lastRunAt: row.last_run_at instanceof Date ? (row.last_run_at as Date).toISOString() : (row.last_run_at as string | null),
    lastSuccessAt: row.last_success_at instanceof Date ? (row.last_success_at as Date).toISOString() : (row.last_success_at as string | null),
    lastError: (row.last_error ?? null) as string | null,
  };
}

function toItem(row: Record<string, unknown>): Item {
  const publishedAt = row.published_at instanceof Date ? (row.published_at as Date) : null;
  return {
    id: row.id as string,
    sourceId: row.source_id as string,
    url: row.url as string,
    identityKey: row.identity_key as string,
    title: (row.title ?? null) as string | null,
    author: (row.author ?? null) as string | null,
    publishedAt: publishedAt ? publishedAt.toISOString() : null,
    body: (row.body ?? null) as string | null,
    ...(typeof row.translated_title === "string" && typeof row.translated_body === "string"
      ? { translation: { title: row.translated_title, body: row.translated_body } } : {}),
    summary: (row.summary ?? null) as string | null,
    coverUrl: (row.cover_url ?? null) as string | null,
    kind: (row.kind ?? null) as string | null,
    meta: (row.meta ?? {}) as Record<string, unknown>,
    firstSeenAt: row.first_seen_at instanceof Date ? (row.first_seen_at as Date).toISOString() : (row.first_seen_at as string),
    createdAt: row.created_at instanceof Date ? (row.created_at as Date).toISOString() : (row.created_at as string),
  };
}

function toContractCandidate(c: RawCandidate, preferBodyHtml: boolean): Candidate {
  const body = preferBodyHtml ? c.bodyHtml ?? c.bodyText : c.bodyText ?? c.bodyHtml;
  return {
    url: c.url,
    title: c.title ?? undefined,
    author: c.author ?? undefined,
    publishedAt: c.publishedAt ? c.publishedAt.toISOString() : undefined,
    body: body ?? undefined,
    summary: c.excerpt ?? undefined,
    coverUrl: c.media?.find((m) => m.kind === "image")?.url,
    meta: (c.raw as Record<string, unknown>) ?? undefined,
  };
}

// —— 读取器相关（照搬 collect.ts 去外部依赖）——

async function listingEntries(source: SourceRow, found: RawCandidate[]): Promise<CollectionCandidate[]> {
  let candidates = admitListing(found, source);
  if (source.config.sortByPublishedAt) candidates.sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
  const unreliableDates = source.config.detail?.publishedAtAuthoritative === true;
  const unique = new Map<string, CollectionCandidate>();
  for (const c of candidates) {
    const identityKey =
      c.identityKey ??
      (source.config.preserveUrlFragment === true ? identityKeyForUrl(c.url, { keepFragment: true }) : null) ??
      identityKeyFor({ ...c, sourceId: source.id, via: "fetch" });
    if (identityKey && !unique.has(identityKey)) {
      unique.set(identityKey, {
        ...c,
        identityKey,
        ...(unreliableDates && !c.listingDatesOriginal ? { publishedAt: null, publicationTime: null } : {}),
      });
    }
  }
  return [...unique.values()];
}

function admission(source: SourceRow, known: Map<string, StoredDetail>, firstImport: boolean) {
  const months = Number(source.config._aihot?.initialBackfillMonths ?? 12);
  const floor = firstImport
    ? Date.now() - months * 30 * DAY_MS
    : source.kind === "x_search"
      ? null
      : source.cursor?.initializedAt
        ? Date.parse(String(source.cursor.initializedAt)) - STALE_ON_DISCOVERY_MS
        : null;
  const byListing = (c: RawCandidate) =>
    floor === null || (!firstImport && known.has(c.identityKey!)) || !(c.publishedAt && c.publishedAt.getTime() < floor);
  return {
    byListing,
    admits: (c: RawCandidate) => byListing(c) && filterPublicationWindow([c], source.config.publishedAfter).length > 0,
  };
}

async function storedDetails(sourceId: string, identities: string[]): Promise<Map<string, StoredDetail>> {
  if (identities.length === 0) return new Map();
  const rows = await sql<StoredDetail[]>`
    SELECT identity_key, source_id, title, published_at, summary, body,
      meta->'collectionDetail'->>'rules' AS rules
    FROM items WHERE source_id = ${sourceId} AND identity_key = ANY(${identities}::text[])`;
  return new Map(rows.map((r) => [r.identity_key, r]));
}

function fromStored(c: CollectionCandidate, stored: StoredDetail, source: SourceRow, rules: string | null): boolean {
  const d = source.config.detail;
  if (d?.titleSelector || d?.titleRegex) c.title = stored.title ?? c.title;
  const current = stored.rules === rules;
  if ((current || d?.publishedAtAuthoritative !== true) && !c.publishedAt) {
    c.publishedAt = stored.published_at;
    c.publicationTime = null;
  }
  return current;
}

function detailNeed(c: CollectionCandidate, stored: StoredDetail | undefined, source: SourceRow, listingTitle: string): DetailNeed | null {
  const d = source.config.detail!;
  const storedHeadline = !!stored && isCallToActionTitle(listingTitle) && !isCallToActionTitle(stored.title ?? "");
  const need: DetailNeed = {
    date: !c.listingDatesOriginal && (d.publishedAtAuthoritative === true || !(stored?.published_at || c.publishedAt) || d.upgradeDatePrecision === true),
    title: !!(d.titleSelector || d.titleRegex) && (d.titleAuthoritative === true || (!storedHeadline && needsTitle(c.title))),
    summary: !!d.summarySelector && !(stored?.summary || c.excerpt),
    body: readsWhole(source) && (stored == null || stored.body === null) && !c.bodyText && (!c.bodyStatus || c.bodyStatus === "pending"),
  };
  return need.date || need.title || need.summary ? need : null;
}

function applyDetail(c: CollectionCandidate, got: Awaited<ReturnType<typeof fetchDetail>>, rules: string): void {
  c.detailRules = rules;
  if (got.title) c.title = got.title;
  if (got.summary) c.excerpt = got.summary;
  if (got.body) {
    c.bodyHtml = got.body.html;
    c.bodyText = got.body.text;
    c.bodyStatus = "ok";
    if (!c.media?.length) c.media = got.body.images as CollectionCandidate["media"];
  }
  if (got.publishedAt && (!c.publishedAt || Math.abs(got.publishedAt.getTime() - c.publishedAt.getTime()) < DAY_MS)) {
    c.publishedAt = got.publishedAt;
    c.publicationTime = got.publicationTime;
  }
}

async function enrichDetails(
  candidates: CollectionCandidate[],
  source: SourceRow,
  known: Map<string, StoredDetail>,
  opts: { budget: number; after?: string; datedOut: DatedOut; retries: Retries; admits: (c: RawCandidate) => boolean },
): Promise<DetailReads> {
  const rules = detailRulesOf(source);
  const reads: DetailReads = { attempts: 0, pending: 0, failures: [], refused: [], listed: new Map(), retries: {} };
  let providerBudgetSpent = false;
  const start = candidates.findIndex((c) => c.identityKey === opts.after) + 1;
  const ordered = [...candidates.slice(start), ...candidates.slice(0, start)];
  for (const c of ordered) {
    const stored = known.get(c.identityKey!);
    if (stored && stored.source_id !== source.id) continue;
    const listingTitle = c.title;
    if (stored && fromStored(c, stored, source, rules)) continue;
    const need = rules === null ? null : detailNeed(c, stored, source, listingTitle);
    if (!need) continue;
    const listed = c.publishedAt?.toISOString() ?? null;
    const seen = opts.datedOut[c.identityKey!];
    const remembered = seen?.[1] ? new Date(seen[1]) : null;
    const retry = opts.retries[c.identityKey!];
    if (seen && seen[0] === listed && !opts.admits({ ...c, publishedAt: remembered })) {
      c.publishedAt = remembered;
      reads.listed.set(c.identityKey!, seen);
      if (currentDateRead(seen)) continue;
    }
    if (providerBudgetSpent || reads.attempts >= opts.budget || (retry && Date.now() < Date.parse(retry[1]) + retryWait(retry[0]))) {
      reads.pending += 1;
      if (retry) reads.retries[c.identityKey!] = retry;
    } else {
      reads.attempts += 1;
      reads.after = c.identityKey;
      try {
        const got = await fetchDetail(c.url, source, need);
        if (got.publishedAt) c.publishedAt = listed ? new Date(listed) : null;
        applyDetail(c, got, rules!);
        reads.listed.set(c.identityKey!, [listed, c.publishedAt?.toISOString() ?? null, Date.now()]);
      } catch (error) {
        if (shutdownSignal.signal.aborted) throw error;
        const failed = !(error instanceof BudgetExceededError);
        const refused = error instanceof HttpStatusError && error.status < 500 && ![404, 408, 425, 429].includes(error.status);
        if (!failed) providerBudgetSpent = true;
        else (refused ? reads.refused : reads.failures).push({ url: c.url, error: String(error instanceof Error ? error.message : error).slice(0, 300) });
        if (refused) {
          c.detailRules = rules!;
          reads.listed.set(c.identityKey!, [listed, c.publishedAt?.toISOString() ?? null, null]);
        } else {
          reads.pending += 1;
          if (failed) reads.retries[c.identityKey!] = [(retry?.[0] ?? 0) + 1, new Date().toISOString()];
          else if (retry) reads.retries[c.identityKey!] = retry;
        }
      }
    }
  }
  return reads;
}

// —— 存储 ——

function itemValues(c: CollectionCandidate) {
  const body = c.bodyText ?? c.bodyHtml ?? null;
  const summary = c.excerpt ?? null;
  const coverUrl = c.media?.find((m) => m.kind === "image")?.url ?? null;
  const meta: Record<string, unknown> = { ...((c.raw as Record<string, unknown>) ?? {}) };
  if (c.detailRules) meta.collectionDetail = { rules: c.detailRules };
  return { body, summary, coverUrl, meta };
}

async function upsertItem(db: Tx, sourceId: string, kind: string, c: CollectionCandidate): Promise<boolean> {
  const { body, summary, coverUrl, meta } = itemValues(c);
  const title = c.title ?? null;
  const author = c.author ?? null;
  const publishedAt = c.publishedAt ?? null;
  const inserted = await db`INSERT INTO items (id, source_id, url, identity_key, title, author, published_at, body, summary, cover_url, kind, meta)
    VALUES (${newArticleId()}, ${sourceId}, ${c.url}, ${c.identityKey!}, ${title}, ${author}, ${publishedAt}, ${body}, ${summary}, ${coverUrl}, ${kind}, ${db.json(meta as never)})
    ON CONFLICT (source_id, identity_key) DO NOTHING RETURNING id`;
  if (inserted.length) return true;
  // 列表没有提供某个字段不代表删除详情；缓存命中时也必须保留正文和规则元数据。
  await db`UPDATE items SET title = COALESCE(${title}, title), author = COALESCE(${author}, author),
    published_at = COALESCE(${publishedAt}, published_at), body = COALESCE(${body}, body),
    summary = COALESCE(${summary}, summary), cover_url = COALESCE(${coverUrl}, cover_url),
    meta = meta || ${db.json(meta as never)}
    WHERE source_id = ${sourceId} AND identity_key = ${c.identityKey!}`;
  return false;
}

async function storeItems(db: Tx, sourceId: string, kind: string, candidates: CollectionCandidate[]): Promise<StoredResult> {
  let created = 0;
  let duplicated = 0;
  for (const c of candidates.toSorted((a, b) => compareKeys(a.identityKey!, b.identityKey!))) {
    const inserted = await upsertItem(db, sourceId, kind, c);
    if (inserted) created += 1;
    else duplicated += 1;
  }
  return { created, duplicated };
}

// —— 记录（成功推进 cursor / 失败退避，不写 fetch_runs）——

async function recordFailure(sourceId: string, message: string, error: unknown): Promise<void> {
  const budget = error instanceof BudgetExceededError;
  const transientListing = error instanceof ListingTransportError;
  await sql`
    UPDATE sources SET last_run_at = now(),
      fail_count = CASE WHEN ${budget} THEN fail_count ELSE fail_count + 1 END,
      last_error = ${message},
      next_fetch_at = now() + make_interval(mins => CASE WHEN ${budget} THEN 15 ELSE LEAST(
        interval_minutes * (fail_count + 2),
        CASE WHEN ${transientListing} THEN 5 * (1 << LEAST(fail_count, 7)) ELSE 360 END,
        360
      ) END),
      updated_at = now()
    WHERE id = ${sourceId}`;
}

// —— 门面实现 ——

export function createCollector(): Collector {
  async function loadSource(id: string): Promise<SourceRecord | null> {
    const rows = await sql`SELECT * FROM sources WHERE id = ${id}`;
    return rows.length ? toRecord(rows[0] as Record<string, unknown>) : null;
  }

  return {
    async listSources(): Promise<SourceRecord[]> {
      const rows = await sql`SELECT * FROM sources ORDER BY created_at DESC`;
      return (rows as unknown as Record<string, unknown>[]).map(toRecord);
    },

    async getSource(id: string): Promise<SourceRecord | null> {
      return loadSource(id);
    },

    async upsertSource(input: SourceInput): Promise<SourceRecord> {
      input = validateInput(sourceInputSchema, input);
      const connector = getConnector(input.kind);
      if (!connector) throw new CollectorError(400, `unknown kind: ${input.kind}`);
      const unsupported = unsupportedConfig(input.kind as SourceRow["kind"], input.config);
      if (unsupported.length) throw new UnsupportedConfig(`不支持的配置项：${unsupported.join("、")}`);
      const config = sql.json(input.config as never);
      const meta = sql.json((input.meta ?? {}) as never);
      if (input.id) {
        const sourceId = input.id;
        return mutateSource(sourceId, async () => {
          const changed = sql`kind IS DISTINCT FROM ${input.kind} OR config IS DISTINCT FROM ${config}`;
          // Keep the directory identity when legacy clients replace the rest of the metadata.
          await sql`UPDATE sources SET name = ${input.name}, kind = ${input.kind}, config = ${config},
            meta = CASE WHEN jsonb_typeof(meta->'sourceKey') = 'string' AND btrim(meta->>'sourceKey') <> ''
              THEN ${meta}::jsonb || jsonb_build_object('sourceKey', meta->'sourceKey')
              ELSE ${meta} END,
            tier = ${input.tier ?? null}, interval_minutes = ${input.intervalMinutes ?? 60}, enabled = ${input.enabled ?? true}, updated_at = now(),
            cursor = CASE WHEN ${changed} THEN NULL ELSE cursor END,
            fail_count = CASE WHEN ${changed} THEN 0 ELSE fail_count END,
            last_error = CASE WHEN ${changed} THEN NULL ELSE last_error END,
            last_run_at = CASE WHEN ${changed} THEN NULL ELSE last_run_at END,
            last_success_at = CASE WHEN ${changed} THEN NULL ELSE last_success_at END,
            last_collection = CASE WHEN ${changed} THEN NULL ELSE last_collection END,
            next_fetch_at = CASE WHEN ${changed} THEN NULL ELSE next_fetch_at END
            WHERE id = ${sourceId}`;
          const record = await loadSource(sourceId);
          if (!record) throw new CollectorError(404, `source not found: ${sourceId}`);
          return record;
        });
      }
      const id = newArticleId();
      await sql`INSERT INTO sources (id, name, kind, config, meta, tier, interval_minutes, enabled)
        VALUES (${id}, ${input.name}, ${input.kind}, ${config}, ${meta}, ${input.tier ?? null}, ${input.intervalMinutes ?? 60}, ${input.enabled ?? true})`;
      return (await loadSource(id))!;
    },

    async deleteSource(id: string): Promise<void> {
      await mutateSource(id, async () => { await sql`DELETE FROM sources WHERE id = ${id}`; });
    },

    async pauseSource(id: string): Promise<void> {
      await sql`UPDATE sources SET enabled = false, updated_at = now() WHERE id = ${id}`;
    },

    async resumeSource(id: string): Promise<void> {
      await sql`UPDATE sources SET enabled = true, updated_at = now() WHERE id = ${id}`;
    },

    async preview(input: SourceInput, { preferBodyHtml = false } = {}): Promise<PreviewResult> {
      input = validateInput(sourceInputSchema, input);
      const connector = getConnector(input.kind);
      if (!connector) throw new CollectorError(400, `unknown kind: ${input.kind}`);
      const unsupported = unsupportedConfig(input.kind as SourceRow["kind"], input.config);
      if (unsupported.length) throw new UnsupportedConfig(`不支持的配置项：${unsupported.join("、")}`);
      const row: SourceRow = {
        id: input.id ?? "preview",
        name: input.name,
        kind: input.kind as SourceRow["kind"],
        config: input.config as Record<string, unknown>,
        tier: input.tier ?? "",
        participation_mode: "isolated",
        uses: [],
        interval_minutes: input.intervalMinutes ?? 60,
        enabled: true,
        cursor: null,
        fail_count: 0,
      };
      const warnings: string[] = [];
      let candidates: RawCandidate[] = [];
      try {
        const read = await connector.read(row);
        candidates = read.candidates;
      } catch (error) {
        warnings.push(String(error instanceof Error ? error.message : error));
      }
      const listed = await listingEntries(row, candidates);
      return { candidates: listed.map((candidate) => toContractCandidate(candidate, preferBodyHtml)), warnings };
    },

    async collect(sourceId: string): Promise<CollectRunSummary> {
      const startedAt = new Date().toISOString();
      const finish = (r: Partial<CollectRunSummary>): CollectRunSummary => ({
        sourceId, startedAt, finishedAt: new Date().toISOString(),
        found: 0, admitted: 0, created: 0, duplicated: 0, error: null, ...r,
      });
      if (collecting.has(sourceId)) return finish({ error: "busy" });
      collecting.add(sourceId);
      try {
        const record = await loadSource(sourceId);
        if (!record) return finish({ error: "missing" });
        if (!record.enabled) return finish({ error: "paused" });
        const connector = getConnector(record.kind);
        if (!connector) return finish({ error: `unknown kind: ${record.kind}` });
        if (record.kind === "external") return finish({});
        const source = toSourceRow(record);

        let found = 0;
        let created = 0;
        let duplicated = 0;
        let admitted = 0;
        try {
          const unsupported = unsupportedConfig(source.kind, source.config);
          if (unsupported.length) throw new Error(`unsupported config: ${unsupported.join(", ")}`);
          const firstImport = !source.cursor?.initializedAt;
          const d = source.config.detail;
          const rules = detailRulesOf(source);
          const nextCursor: Record<string, unknown> = { ...(source.cursor ?? {}) };
          let candidates: CollectionCandidate[];
          let paidReceiptIds: number[] = [];

          if (source.kind === "rss") {
            const expiredDates = Object.values((source.cursor?.detailDatedOut ?? {}) as DatedOut).some((read) => !currentDateRead(read));
            const force = expiredDates || (!!rules && source.cursor?.detailRules !== rules);
            const read = await connector.read(source, { force });
            candidates = read.candidates;
            if (!firstImport && read.cursorFragment?.rss) nextCursor.rss = read.cursorFragment.rss;
            else if (firstImport) delete nextCursor.rss;
          } else if (source.kind === "x_search") {
            const read = await connector.read(source);
            candidates = read.candidates;
            paidReceiptIds = read.paidReceiptIds ?? [];
            const frag = read.cursorFragment ?? {};
            const lastId = frag.lastTweetId as string | null;
            const backlog = (frag.xBacklog ?? []) as unknown[];
            if (lastId && !(nextCursor.lastTweetId && BigInt(String(nextCursor.lastTweetId)) > BigInt(lastId))) nextCursor.lastTweetId = lastId;
            if (backlog.length) nextCursor.xBacklog = backlog;
            else delete nextCursor.xBacklog;
          } else {
            const read = await connector.read(source);
            candidates = read.candidates;
          }

          found = candidates.length;
          candidates = await listingEntries(source, candidates);
          const known = d || (!firstImport && source.kind !== "x_search")
            ? await storedDetails(sourceId, candidates.map((c) => c.identityKey!).filter(Boolean))
            : new Map<string, StoredDetail>();
          const { byListing, admits } = admission(source, known, firstImport);
          candidates = candidates.filter(byListing);
          if (firstImport) candidates = candidates.slice(0, Number(source.config._aihot?.initialBackfillLimit ?? 30));

          const reads = await enrichDetails(candidates, source, known, {
            budget: Number(d?.maxFetches ?? 0),
            admits,
            after: source.cursor?.detailRules === rules ? (source.cursor?.detailAfter as string) : undefined,
            datedOut: source.cursor?.detailRules === rules ? ((source.cursor?.detailDatedOut ?? {}) as DatedOut) : {},
            retries: source.cursor?.detailRules === rules ? ((source.cursor?.detailRetries ?? {}) as Retries) : {},
          });

          if (d) {
            nextCursor.detailRules = rules;
            if (reads.after) nextCursor.detailAfter = reads.after;
            if (source.kind === "rss" && reads.pending > 0) delete nextCursor.rss;
          } else {
            delete nextCursor.detailRules;
            delete nextCursor.detailAfter;
          }

          const datedOut: DatedOut = {};
          const admittedCandidates = candidates.filter((c) => {
            if (admits(c)) return true;
            if (source.kind === "rss" && c.publishedAt && c.publishedAt.getTime() > Date.now() + FUTURE_TOLERANCE_MS) delete nextCursor.rss;
            const listed = reads.listed.get(c.identityKey!);
            if (listed !== undefined) datedOut[c.identityKey!] = listed;
            return false;
          });
          if (found) {
            nextCursor.detailDatedOut = datedOut;
            nextCursor.detailRetries = reads.retries;
          }
          if (!d || !Object.keys(nextCursor.detailDatedOut ?? {}).length) delete nextCursor.detailDatedOut;
          if (!d || !Object.keys(nextCursor.detailRetries ?? {}).length) delete nextCursor.detailRetries;
          admitted = admittedCandidates.length;

          if (firstImport) nextCursor.initializedAt = new Date().toISOString();
          nextCursor.lastOkAt = new Date().toISOString();
          const stored = await sql.begin(async (tx) => {
            const result = await storeItems(tx, sourceId, source.kind, admittedCandidates);
            await recordSuccessTx(tx, sourceId, nextCursor, { found, admitted, ...result });
            for (const receiptId of paidReceiptIds) await completeReceipt(tx, receiptId);
            return result;
          });
          created = stored.created;
          duplicated = stored.duplicated;
          return finish({ found, admitted, created, duplicated });
        } catch (error) {
          if (shutdownSignal.signal.aborted) throw error;
          const message = String(error instanceof Error ? error.message : error).slice(0, 1000);
          await recordFailure(sourceId, message, error);
          return finish({ found, admitted, created, duplicated, error: message });
        }
      } finally {
        collecting.delete(sourceId);
      }
    },

    async listItems(q: ListItemsQuery): Promise<ListItemsResult> {
      q = validateInput(listItemsQuerySchema, q);
      const limit = q.limit ?? 50;
      let cursorAt: string | null = null;
      let cursorId: string | null = null;
      if (q.cursor) {
        const [at, id] = q.cursor.split("|");
        cursorAt = at;
        cursorId = id;
      }
      const rows = await sql`
        WITH page AS (
          SELECT *, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM items
          WHERE ${q.sourceId ? sql`source_id = ${q.sourceId}` : sql`TRUE`}
          ${q.q ? sql`AND (strpos(lower(coalesce(title, '')), lower(${q.q})) > 0
                         OR strpos(lower(coalesce(summary, '')), lower(${q.q})) > 0)` : sql``}
          ${cursorAt && cursorId ? sql`AND (created_at, id) < (${cursorAt}::text::timestamptz, ${cursorId})` : sql``}
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit + 1}
        )
        SELECT page.*, t.title AS translated_title, t.body AS translated_body
        FROM page LEFT JOIN article_translations t ON t.content_key = article_translation_key(page.title, page.body)
        ORDER BY page.created_at DESC, page.id DESC`;
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit) as unknown as Record<string, unknown>[];
      const items = page.map(toItem);
      const last = page[page.length - 1];
      const nextCursor = hasMore && last ? `${last.cursor_at}|${last.id}` : null;
      return { items, nextCursor };
    },

    async health(): Promise<SourceHealth[]> {
      const rows = (await sql`SELECT id, name, kind, enabled, fail_count, last_run_at, last_success_at, last_error FROM sources ORDER BY name`) as unknown as Record<string, unknown>[];
      return rows.map((r) => ({
        sourceId: r.id as string,
        name: r.name as string,
        kind: r.kind as string,
        enabled: Boolean(r.enabled),
        failCount: Number(r.fail_count ?? 0),
        lastRunAt: r.last_run_at instanceof Date ? (r.last_run_at as Date).toISOString() : (r.last_run_at as string | null),
        lastSuccessAt: r.last_success_at instanceof Date ? (r.last_success_at as Date).toISOString() : (r.last_success_at as string | null),
        lastError: (r.last_error ?? null) as string | null,
      }));
    },

    async ingestItems(inputs: ExternalItemInput[]): Promise<IngestResult> {
      inputs = validateInput(externalItemsSchema, inputs);
      return sql.begin(async (tx) => {
        let accepted = 0;
        let duplicated = 0;
        const itemIds: string[] = [];
        // 统一条目锁顺序，避免两个相反顺序的批次持有唯一键锁后互相等待。
        const ordered = inputs.map((input, index) => ({
          input, index,
          identityKey: input.identityKey || identityKeyForUrl(input.url) || `src:${input.sourceId}:${sha256(`${input.url}\u0001${input.title ?? ""}`).slice(0, 32)}`,
        })).sort((a, b) => compareKeys(a.input.sourceId, b.input.sourceId) || compareKeys(a.identityKey, b.identityKey));
        for (const { input, index, identityKey } of ordered) {
          const [source] = await tx`SELECT kind FROM sources WHERE id = ${input.sourceId}`;
          if (!source) throw new CollectorError(404, `source not found: ${input.sourceId}`);
          const id = newArticleId();
          const inserted = await tx`INSERT INTO items (id, source_id, url, identity_key, title, author, published_at, body, summary, cover_url, kind, meta)
            VALUES (${id}, ${input.sourceId}, ${input.url}, ${identityKey}, ${input.title ?? null}, ${input.author ?? null},
              ${input.publishedAt ? new Date(input.publishedAt) : null}, ${input.body ?? null}, ${input.summary ?? null}, ${input.coverUrl ?? null},
              ${input.kind ?? source.kind}, ${tx.json((input.meta ?? {}) as never)})
            ON CONFLICT (source_id, identity_key) DO NOTHING RETURNING id`;
          if (!inserted.length) {
            duplicated += 1;
            continue;
          }
          accepted += 1;
          itemIds[index] = id;
        }
        return { accepted, duplicated, itemIds: itemIds.filter(Boolean) };
      });
    },
  };
}

// 在事务里写成功记录（供 collect 的 sql.begin 使用）。
async function recordSuccessTx(
  tx: Tx,
  sourceId: string,
  cursor: Record<string, unknown>,
  counts: Pick<CollectRunSummary, "found" | "admitted" | "created" | "duplicated">,
): Promise<void> {
  await tx`
    UPDATE sources SET last_run_at = now(), last_success_at = now(), fail_count = 0, last_error = NULL,
      cursor = ${JSON.stringify(cursor)}, last_collection = ${tx.json(counts)},
      next_fetch_at = now() + make_interval(mins => interval_minutes), updated_at = now()
    WHERE id = ${sourceId}`;
}
