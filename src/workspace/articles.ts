import type { FastifyInstance } from "fastify";
import { credential } from "../config.ts";
import { isTeaser } from "../connectors/rss.ts";
import { isCallToActionTitle } from "../connectors/web-list.ts";
import type { Candidate } from "../contracts/connector.ts";
import type { SourceContentKind, WorkspaceArticle, WorkspaceArticles } from "../contracts/workspace.ts";
import { isSignInUrl, pageRules, readableDocument, type PageRules } from "../content/extract.ts";
import { sql } from "../db.ts";
import type { Collector, SourceInput } from "../engine/collector.ts";
import { guardedFetch, languageHeaders } from "../lib/http-fetch.ts";
import { assertPageContent, contentDocument } from "../lib/page-content.ts";
import { articleBodyText, collapseWhitespace, stripTags } from "../lib/text.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { isVideoPageUrl } from "../lib/video-url.ts";
import { publicCollectionError, publicLink } from "./public.ts";

const articleLimit = 12;
const storedCandidateLimit = articleLimit * 5;
const detailLimit = 6;
const detailConcurrency = 2;
const extractedTextMinChars = 200;
const previewOnlyMessage = "本次没有读到可展示的文章正文";
const paidListingHosts = /(?:^|\.)(?:r\.jina\.ai|api\.socialdata\.tools|dajiala\.com)$/i;

interface StoredArticleRow {
  source_id: string;
  url: string;
  title: string;
  body: string;
  summary: string | null;
  published_at: Date | string | null;
  translated_title?: string | null;
  translated_body?: string | null;
}

export interface DirectoryArticleSource {
  directoryKey: string;
  contentKind: SourceContentKind;
  input: SourceInput;
}

function publicArticleUrl(value: string): string | null {
  const url = publicLink(value);
  if (!url || isVideoPageUrl(url) || isSignInUrl(url)) return null;
  const { hostname, pathname } = new URL(url);
  if (paidListingHosts.test(hostname) || /^(?:podcasts\.apple\.com|www\.xiaoyuzhoufm\.com)$/i.test(hostname)
    || /\.(?:mp3|m4a|aac|ogg|wav|flac|mp4|m3u8|webm)(?:$|\/)/i.test(pathname)) return null;
  return url;
}

function canRefresh({ contentKind, input: source }: DirectoryArticleSource): boolean {
  if (contentKind !== "article" || !["rss", "web_list", "json_list"].includes(source.kind)) return false;
  const { method, headers, bodyJson } = source.config;
  if ((method !== undefined && (typeof method !== "string" || method.toUpperCase() !== "GET"))
    || (headers !== undefined && Object.keys(Object(headers)).length > 0) || bodyJson !== undefined) return false;
  const address = publicLink(source.config[source.kind === "rss" ? "feedUrl" : "url"]);
  if (!address) return false;
  const { hostname } = new URL(address);
  return !paidListingHosts.test(hostname) && !(hostname === "api.github.com" && credential("collectors", "GITHUB_TOKEN"));
}

const wallText = /(?:^|\n)\s*(?:subscribe|sign in|log in|register|become a (?:member|subscriber)) to (?:continue reading|read (?:the full|this) (?:article|post))\b|(?:本文仅限(?:付费)?订阅者阅读|订阅后(?:继续阅读|查看全文)|登录后(?:继续阅读|查看全文))/i;
const signInHeading = /^(?:please\s+)?(?:sign in|log in|sign up|subscriber login|登录|注册)(?:$|\s+to\b|[·—:：])/i;

function published(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function article(candidate: Candidate): WorkspaceArticle | null {
  const url = publicArticleUrl(candidate.url);
  const title = candidate.title ? stripTags(candidate.title) : "";
  const body = candidate.body ? articleBodyText(candidate.body) : "";
  if (!url || !title || isCallToActionTitle(title) || !body || isTeaser(body) || wallText.test(body)) return null;
  if (candidate.summary && collapseWhitespace(articleBodyText(candidate.summary)) === collapseWhitespace(body)) return null;
  try { assertPageContent(title, body); } catch { return null; }
  return { url, title, body, publishedAt: published(candidate.publishedAt) };
}

function storedArticle(row: StoredArticleRow) {
  const entry = article({ url: row.url, title: row.title, body: row.body, summary: row.summary ?? undefined, publishedAt: published(row.published_at) ?? undefined });
  if (entry && row.translated_title && row.translated_body) {
    entry.translation = { title: row.translated_title, body: row.translated_body };
  }
  return entry;
}

function recentArticles(articles: WorkspaceArticle[], keepFragment: boolean): WorkspaceArticle[] {
  const sorted = articles.toSorted((left, right) => (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""));
  const seen = new Set<string>();
  const result: WorkspaceArticle[] = [];
  for (const entry of sorted) {
    const key = identityKeyForUrl(entry.url, { keepFragment });
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(entry);
    if (result.length >= articleLimit) break;
  }
  return result;
}

async function readArticlePage(candidate: Candidate, rules: PageRules) {
  const url = publicArticleUrl(candidate.url);
  if (!url) return null;
  const target = new URL(url);
  if (rules.bodyUrlSuffix) target.pathname += rules.bodyUrlSuffix;
  try {
    // No renderer, authenticated session or cover follow-ups are involved in a workspace sample.
    const response = await guardedFetch(target.href, { headers: languageHeaders(rules.acceptLanguage), timeoutMs: 12_000, maxBytes: 4 * 1024 * 1024 });
    if (response.status !== 200 || !publicArticleUrl(response.url)) return null;
    const contentType = response.headers.get("content-type") ?? "";
    const text = response.text();
    if (/^text\/(?:plain|markdown)\b/i.test(contentType)) {
      return text.trim().length >= extractedTextMinChars ? article({ ...candidate, body: text, summary: undefined }) : null;
    }
    if (!/html/i.test(contentType) || /"isAccessibleForFree"\s*:\s*(?:false\b|"false")/i.test(text)) return null;
    const document = contentDocument(text);
    if (document.querySelector('[data-paywall]:not([data-paywall="false"]), [data-testid="paywall"]')) return null;
    const heading = collapseWhitespace(document.querySelector("h1")?.textContent ?? "");
    if (signInHeading.test(heading) && document.querySelector('form input[type="password"]')) return null;
    const extracted = readableDocument(document, response.url, rules);
    if (!extracted) return null;
    return article({ ...candidate, body: extracted.html, summary: undefined, publishedAt: published(extracted.publishedAt) ?? candidate.publishedAt });
  } catch {
    return null;
  }
}

interface ArticleSample {
  articles: WorkspaceArticle[];
  checked_at: Date;
  message: string | null;
}

function loadStoredArticleCandidates(collectionSourceId?: string) {
  return sql<StoredArticleRow[]>`
    SELECT s.id AS source_id, entry.url, entry.title, entry.body, entry.summary, entry.published_at
      ${collectionSourceId === undefined ? sql`` : sql`, t.title AS translated_title, t.body AS translated_body`}
    FROM sources AS s
    CROSS JOIN LATERAL (
      SELECT id, url, title, body, summary, published_at, first_seen_at FROM items
      WHERE source_id = s.id AND NULLIF(btrim(title), '') IS NOT NULL AND NULLIF(btrim(body), '') IS NOT NULL
      ORDER BY published_at DESC NULLS LAST, first_seen_at DESC, id DESC LIMIT ${storedCandidateLimit}
    ) AS entry
    ${collectionSourceId === undefined ? sql`` : sql`
      LEFT JOIN article_translations t ON t.content_key = article_translation_key(entry.title, entry.body)
      WHERE s.id = ${collectionSourceId}
      ORDER BY entry.published_at DESC NULLS LAST, entry.first_seen_at DESC, entry.id DESC`}`;
}

function loadArticleSample(directoryKey: string) {
  return sql<ArticleSample[]>`
    SELECT COALESCE((
      SELECT jsonb_agg(entry.article || CASE WHEN t.title IS NULL THEN '{}'::jsonb
        ELSE jsonb_build_object('translation', jsonb_build_object('title', t.title, 'body', t.body)) END
        ORDER BY entry.position)
      FROM jsonb_array_elements(sample.articles) WITH ORDINALITY AS entry(article, position)
      LEFT JOIN article_translations t
        ON t.content_key = article_translation_key(entry.article->>'title', entry.article->>'body')
    ), '[]'::jsonb) AS articles, sample.checked_at, sample.message
    FROM workspace_source_article_samples sample
    WHERE sample.source_key = ${directoryKey}`;
}

async function loadArticles(source: DirectoryArticleSource): Promise<WorkspaceArticles> {
  const { directoryKey, contentKind, input } = source;
  if (contentKind === "program") return { articles: [], checkedAt: null, message: "此信源主要提供节目链接与简介", canRefresh: false };
  const refreshable = canRefresh(source);
  const collectionSourceId = input.id;
  const [samples, rows] = await Promise.all([
    loadArticleSample(directoryKey),
    collectionSourceId === undefined ? [] : loadStoredArticleCandidates(collectionSourceId),
  ]);
  const sample = samples[0];
  const stored = rows.map(storedArticle).filter((value) => value !== null);
  const articles = recentArticles([...stored, ...(sample?.articles ?? [])], input.config.preserveUrlFragment === true);
  return {
    articles,
    checkedAt: sample?.checked_at.toISOString() ?? null,
    message: sample?.message ?? (!articles.length && !refreshable ? "此信源还没有已入库的文章正文" : null),
    canRefresh: refreshable,
  };
}

export async function loadArticleAvailability() {
  const [cached, rows] = await Promise.all([
    sql<{ source_key: string }[]>`SELECT source_key FROM workspace_source_article_samples WHERE jsonb_array_length(articles) > 0`,
    loadStoredArticleCandidates(),
  ]);
  const stored = new Set<string>();
  for (const row of rows) if (!stored.has(row.source_id) && storedArticle(row)) stored.add(row.source_id);
  return { stored, sampled: new Set(cached.map((row) => row.source_key)) };
}

async function saveSample(directoryKey: string, articles: WorkspaceArticle[], message: string | null) {
  await sql`INSERT INTO workspace_source_article_samples AS existing (source_key, articles, checked_at, message)
    VALUES (${directoryKey}, ${sql.json(articles as never)}, now(), ${message})
    ON CONFLICT (source_key) DO UPDATE SET articles = CASE WHEN jsonb_array_length(EXCLUDED.articles) > 0
      THEN EXCLUDED.articles ELSE existing.articles END, checked_at = EXCLUDED.checked_at, message = EXCLUDED.message`;
}

async function refreshArticles({ directoryKey, input }: DirectoryArticleSource, collector: Collector) {
  let preview;
  try { preview = await collector.preview(input, { preferBodyHtml: true }); }
  catch { await saveSample(directoryKey, [], "暂时无法读取此信源，请稍后重试"); return; }
  if (preview.warnings.length && !preview.candidates.length) {
    await saveSample(directoryKey, [], publicCollectionError(preview.warnings[0]));
    return;
  }
  const usable = preview.candidates
    .filter((candidate) => candidate.title && publicArticleUrl(candidate.url))
    .sort((left, right) => (right.publishedAt ?? "").localeCompare(left.publishedAt ?? ""))
    .slice(0, articleLimit * 2);
  const collected: WorkspaceArticle[] = [];
  const pending: Candidate[] = [];
  for (const candidate of usable) {
    const body = article(candidate);
    if (body) collected.push(body);
    else if (pending.length < detailLimit) pending.push(candidate);
  }
  const rules = pageRules(input.config);
  for (let start = 0; start < pending.length; start += detailConcurrency) {
    const pageArticles = await Promise.all(pending.slice(start, start + detailConcurrency).map((candidate) => readArticlePage(candidate, rules)));
    for (const entry of pageArticles) if (entry) collected.push(entry);
  }
  await saveSample(directoryKey, recentArticles(collected, input.config.preserveUrlFragment === true), collected.length ? null : previewOnlyMessage);
}

export function registerWorkspaceArticles(
  app: FastifyInstance,
  basePath: string,
  collector: Collector,
  resolveSource: (directoryKey: string) => Promise<DirectoryArticleSource | null>,
) {
  const refreshes = new Map<string, Promise<void>>();
  app.get<{ Params: { key: string } }>(`${basePath}/:key/articles`, async (request, reply) => {
    const source = await resolveSource(request.params.key);
    if (!source) return reply.code(404).send({ error: "未找到信源" });
    return loadArticles(source);
  });
  app.post<{ Params: { key: string } }>(`${basePath}/:key/articles/refresh`, async (request, reply) => {
    const source = await resolveSource(request.params.key);
    if (!source) return reply.code(404).send({ error: "未找到信源" });
    if (canRefresh(source)) {
      const { directoryKey } = source;
      let running = refreshes.get(directoryKey);
      if (!running) {
        running = refreshArticles(source, collector).finally(() => refreshes.delete(directoryKey));
        refreshes.set(directoryKey, running);
      }
      await running;
    }
    return loadArticles(source);
  });
}
