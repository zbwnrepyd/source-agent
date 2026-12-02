import { setTimeout as delay } from "node:timers/promises";
import { credential } from "../config.ts";
import { isTeaser } from "../connectors/rss.ts";
import { translateArticle, type ArticleTranslationMode, type GenerateTranslation } from "../content/article-translations.ts";
import { sql } from "../db.ts";
import { articleBodyText, collapseWhitespace, stripTags } from "../lib/text.ts";
import { isVideoPageUrl } from "../lib/video-url.ts";
import { deepSeekArticleTranslator, DeepSeekTranslationError, deepSeekTranslationModel, type DeepSeekTranslationUsage } from "../providers/deepseek.ts";
import { localArticleTranslator } from "../providers/ollama.ts";

interface TranslationCandidate {
  content_key: string;
  title: string;
  body: string;
  url: string;
  summary: string | null;
}

function pendingTranslations(limit: number, inFlight: string[] = []) {
  return sql<TranslationCandidate[]>`
    WITH candidates AS (
      SELECT i.title, i.body, i.url, i.summary, COALESCE(i.published_at, i.first_seen_at) AS article_at
      FROM items i JOIN sources s ON s.id = i.source_id
      WHERE s.kind <> 'x_search'
        AND COALESCE(s.meta->>'contentKind',
          CASE WHEN s.meta->>'material' = '节目链接与简介' THEN 'program' END) IS DISTINCT FROM 'program'
        AND i.body IS DISTINCT FROM i.summary
      UNION ALL
      SELECT article.title, article.body, article.url, NULL, sample.checked_at
      FROM workspace_source_article_samples sample
      CROSS JOIN LATERAL jsonb_to_recordset(sample.articles) AS article(title text, body text, url text)
    ), identified AS (
      SELECT article_translation_key(title, body) AS content_key, candidates.*
      FROM candidates
      WHERE NULLIF(btrim(title), '') IS NOT NULL AND NULLIF(btrim(body), '') IS NOT NULL
    ), unique_pending AS (
      SELECT DISTINCT ON (c.content_key) c.*, t.retry_at
      FROM identified c LEFT JOIN article_translations t USING (content_key)
      WHERE (t.content_key IS NULL OR t.retry_at <= now())
        AND c.content_key <> ALL(${sql.array(inFlight)}::text[])
      ORDER BY c.content_key, c.article_at DESC
    )
    SELECT content_key, title, body, url, summary FROM unique_pending
    ORDER BY (retry_at IS NOT NULL), article_at DESC, content_key
    LIMIT ${limit}`;
}

async function translateCandidate(
  candidate: TranslationCandidate,
  generate: GenerateTranslation,
  mode: ArticleTranslationMode = "chunks",
  signal?: AbortSignal,
) {
  const { content_key, url, title, body: storedBody, summary } = candidate;
  const body = articleBodyText(storedBody);
  const isArticle = body && !isVideoPageUrl(url) && !isTeaser(body)
    && (!summary || collapseWhitespace(body) !== collapseWhitespace(articleBodyText(summary)));
  try {
    const translation = isArticle ? await translateArticle({ title: stripTags(title), body }, generate, mode) : null;
    await sql`INSERT INTO article_translations (content_key, title, body)
      VALUES (${content_key}, ${translation?.title ?? null}, ${translation?.body ?? null})
      ON CONFLICT (content_key) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, retry_at = NULL
      WHERE article_translations.retry_at IS NOT NULL`;
    return translation !== null;
  } catch (error) {
    if (signal?.aborted || (error instanceof DeepSeekTranslationError && error.accountBlocked)) throw error;
    await sql`INSERT INTO article_translations (content_key, retry_at)
      VALUES (${content_key}, now() + interval '10 minutes')
      ON CONFLICT (content_key) DO UPDATE SET retry_at = EXCLUDED.retry_at
      WHERE article_translations.retry_at IS NOT NULL`;
    throw error;
  }
}

export async function translateNextArticle(generate: GenerateTranslation): Promise<boolean> {
  const [candidate] = await pendingTranslations(1);
  if (!candidate) return false;
  await translateCandidate(candidate, generate);
  return true;
}

export async function runArticleTranslationWorker(
  model: string,
  signal: AbortSignal,
  onError: (error: unknown) => void,
  options: { pilotRequests?: number; onUsage?: (usage: DeepSeekTranslationUsage) => void } = {},
) {
  const deepSeek = model === deepSeekTranslationModel;
  const key = deepSeek ? credential("integrations", "DEEPSEEK_API_KEY")?.trim() : undefined;
  if (deepSeek && !key) throw new Error("DEEPSEEK_API_KEY is required for DeepSeek article translation");
  if (options.pilotRequests !== undefined && !deepSeek) throw new Error("The article translation pilot requires deepseek-flash");

  const concurrency = deepSeek ? (options.pilotRequests === undefined ? 12 : 4) : 1;
  let mode: ArticleTranslationMode = "chunks";
  if (deepSeek) mode = options.pilotRequests === undefined ? "whole-with-chunk-retry" : "whole";
  const totals = { requests: 0, translated: 0, skipped: 0, failed: 0 };
  const inFlight = new Map<string, Promise<void>>();
  let accountError: DeepSeekTranslationError | undefined;
  let waitUntil = 0;
  try {
    const translate = key ? deepSeekArticleTranslator(key, signal, options.onUsage) : await localArticleTranslator(model, signal);
    const generate: GenerateTranslation = (input) => {
      totals.requests += 1;
      return translate(input);
    };
    while (!signal.aborted && !accountError && totals.requests < (options.pilotRequests ?? Infinity)) {
      const wait = waitUntil - Date.now();
      if (wait > 0) await delay(wait, undefined, { signal });

      const slots = Math.min(concurrency - inFlight.size, (options.pilotRequests ?? Infinity) - totals.requests);
      const candidates = slots > 0
        ? await pendingTranslations(slots, [...inFlight.keys()]).catch((error: unknown) => {
          if (!signal.aborted) onError(error);
          waitUntil = Date.now() + 30_000;
          return null;
        }) : [];
      if (signal.aborted || accountError) break;
      for (const candidate of candidates ?? []) {
        const job = translateCandidate(candidate, generate, mode, signal).then((saved) => {
          if (saved) totals.translated += 1;
          else totals.skipped += 1;
        }).catch((error: unknown) => {
          if (signal.aborted) return;
          totals.failed += 1;
          if (error instanceof DeepSeekTranslationError && error.accountBlocked) {
            accountError = error;
            return;
          }
          if (!deepSeek || (error instanceof DeepSeekTranslationError && (error.status === 429 || error.status >= 500))) {
            waitUntil = Date.now() + 30_000;
          }
          onError(error);
        }).finally(() => inFlight.delete(candidate.content_key));
        inFlight.set(candidate.content_key, job);
      }
      if (inFlight.size) await Promise.race(inFlight.values());
      else if (candidates?.length === 0) {
        if (options.pilotRequests !== undefined) break;
        await delay(30_000, undefined, { signal });
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    await Promise.allSettled(inFlight.values());
  }
  if (accountError && !signal.aborted) throw accountError;
  return totals;
}
