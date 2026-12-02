import { useEffect, useId, useState } from "react";
import type { WorkspaceArticle, WorkspaceArticles, WorkspaceSource } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes } from "./api.ts";
import { articlePreview } from "./article-text.ts";
import { Empty, ExternalLink, QueryStatus } from "./components.tsx";
import { dateLabel, kindLabels } from "./model.ts";

function describeSource(source: WorkspaceSource) {
  return source.description.trim() || source.material.trim() || `${kindLabels[source.kind] ?? source.kind} 信源`;
}

function SourceLinks({ sources }: { sources: WorkspaceSource[] }) {
  return <ul className="reader-directory">
    {sources.map((source) => <li key={source.key}>
      <a href={`#source/${encodeURIComponent(source.key)}`}>
        <strong>{source.name}</strong><span className="directory-arrow" aria-hidden="true">→</span>
        <span className="directory-description">{describeSource(source)}</span>
      </a>
    </li>)}
  </ul>;
}

export function ArticleDirectory({ query }: {
  query: { value?: WorkspaceSource[]; loading: boolean; error?: string; reload: () => void };
}) {
  const sources = query.value ?? [];
  const articleSources = sources.filter((source) => source.contentKind === "article");
  const readableSources = articleSources.filter((source) => source.hasArticles === true);
  const sourcesWithoutArticles = articleSources.filter((source) => source.hasArticles !== true);
  const programSources = sources.filter((source) => source.contentKind === "program");
  return <>
    <header className="page-heading"><h1>信源目录</h1><p>选择信源，阅读它最近发布的文章。</p></header>
    <QueryStatus loading={query.loading && !query.value} error={query.error} reload={query.reload} />
    {query.value && (readableSources.length ? <SourceLinks sources={readableSources} /> : <Empty>暂时没有可读文章。</Empty>)}
    {sourcesWithoutArticles.length > 0 && <details className="directory-programs">
      <summary>暂无可读文章的信源 <span>{sourcesWithoutArticles.length} 个信源</span></summary>
      <SourceLinks sources={sourcesWithoutArticles} />
    </details>}
    {programSources.length > 0 && <details className="directory-programs">
      <summary>节目链接与简介 <span>{programSources.length} 个信源</span></summary>
      <SourceLinks sources={programSources} />
    </details>}
  </>;
}

const pendingRefreshes = new Map<string, Promise<WorkspaceArticles>>();

function refreshArticles(path: string) {
  const current = pendingRefreshes.get(path);
  if (current) return current;
  const pending = request<WorkspaceArticles>(`${path}/refresh`, { method: "POST" })
    .finally(() => pendingRefreshes.delete(path));
  pendingRefreshes.set(path, pending);
  return pending;
}

export function ArticleSource({ source }: { source: WorkspaceSource }) {
  const path = `${byId(routes.sources, source.key)}/articles`;
  const [result, setResult] = useState<WorkspaceArticles>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let reading = true;
    setLoading(true);
    setError(undefined);
    async function load() {
      try {
        const saved = await request<WorkspaceArticles>(path, { signal });
        if (signal.aborted) return;
        setResult(saved);
        if (!saved.articles.length && saved.checkedAt === null && saved.canRefresh) {
          reading = false;
          setLoading(false);
          setRefreshing(true);
          const latest = await refreshArticles(path);
          if (!signal.aborted) setResult(latest);
        }
      } catch (cause) {
        if (!signal.aborted) setError(errorText(cause));
      } finally {
        if (!signal.aborted) {
          if (reading) setLoading(false);
          else setRefreshing(false);
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [path, revision]);

  async function refresh() {
    setRefreshing(true);
    setError(undefined);
    try { setResult(await refreshArticles(path)); }
    catch (cause) { setError(errorText(cause)); }
    finally { setRefreshing(false); }
  }

  return <div className="article-source">
    <header className="page-heading article-source-heading">
      <a className="reader-back" href="#sources">← 返回信源目录</a>
      <h1>{source.name}</h1>
      <p>{describeSource(source)}</p>
    </header>
    <div className="article-toolbar">
      <h2>最新文章</h2>
      {result?.checkedAt && <time dateTime={result.checkedAt}>上次检查 {dateLabel(result.checkedAt, true)}</time>}
      {result?.canRefresh && <button type="button" disabled={loading || refreshing} onClick={() => void refresh()}>刷新文章</button>}
    </div>
    <QueryStatus loading={loading} error={error} reload={!result ? () => setRevision((value) => value + 1) : undefined} />
    {refreshing && <p className="message" role="status">正在抓取文章…</p>}
    {!refreshing && result?.message && <p className="message warning" role="status">{result.message}</p>}
    {!loading && !refreshing && !error && result?.articles.length === 0 && !result.message &&
      <Empty>暂无可以阅读的文章。</Empty>}
    {result?.articles.length ? <ol className="article-list">
      {result.articles.map((article) => <li key={article.url}><ArticleCard article={article} /></li>)}
    </ol> : null}
  </div>;
}

function ArticleCard({ article }: { article: WorkspaceArticle }) {
  const [expanded, setExpanded] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const bodyId = useId();
  const translation = showOriginal ? undefined : article.translation;
  const fullText = translation?.body ?? article.body;
  const preview = articlePreview(fullText);
  return <article className="surface article-card">
    {article.publishedAt ? <time dateTime={article.publishedAt}>{dateLabel(article.publishedAt)}</time> : <span className="article-date">发布时间未提供</span>}
    <h3 lang={translation ? "zh-Hans" : article.translation ? "en" : undefined}>{translation?.title ?? article.title}</h3>
    {fullText && <p className="article-body" id={bodyId} lang={translation ? "zh-Hans" : article.translation ? "en" : undefined}>{expanded ? fullText : preview.text}</p>}
    <div className="article-actions">
      {preview.truncated && <button type="button" className="text-button" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)}>{expanded ? "收起全文" : "展开全文"}</button>}
      {article.translation && <button type="button" className="text-button" aria-controls={bodyId} onClick={() => setShowOriginal(!showOriginal)}>{showOriginal ? "显示中文译文" : "显示英文原文"}</button>}
      <ExternalLink href={article.url}>{article.translation ? "打开原文网页" : "阅读原文"}</ExternalLink>
    </div>
  </article>;
}
