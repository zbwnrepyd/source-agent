import { useState } from "react";
import type { FormEvent } from "react";
import type { Item, ListItemsResult } from "../../src/contracts/item.ts";
import type { EvidenceNote, WorkspaceSource } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes, useResource } from "./api.ts";
import { Empty, ExternalLink, Indicator, QueryStatus, useOpenDetail } from "./components.tsx";
import { EvidenceCard, EvidenceForm } from "./evidence.tsx";
import { dateLabel, fidelityLabels, materialFidelity } from "./model.ts";

function readableText(value: string) {
  if (!/<\/?(?:p|br|div|a|span|li|strong|blockquote|article|section)(?:\s|>|\/)/i.test(value)) return value;
  // A template keeps embedded media and scripts inert. React only receives its plain text.
  const template = document.createElement("template");
  template.innerHTML = value.replace(/<br\b[^>]*>|<\/(?:p|div|li|blockquote|section|article)\s*>/gi, "$&\n");
  template.content.querySelectorAll("style, script, template").forEach((element) => element.remove());
  return template.content.textContent?.trim() ?? "";
}

export function Materials({ sources, sourceId, onSource }: { sources: WorkspaceSource[]; sourceId: string; onSource: (value: string) => void }) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [revision, setRevision] = useState(0);
  function submit(event: FormEvent) { event.preventDefault(); setTerm(search.trim()); setRevision((value) => value + 1); }
  const options = sources.filter((source) => source.sourceId);
  return <>
    <form className="toolbar item-filters" onSubmit={submit}>
      <label className="search"><span aria-hidden="true"/><input type="search" aria-label="搜索素材" placeholder="搜索标题或来源简介" maxLength={200} value={search} onChange={(event) => {
        setSearch(event.target.value);
        if (!event.target.value) setTerm("");
      }} /></label>
      <select aria-label="按信源筛选素材" value={sourceId} onChange={(event) => onSource(event.target.value)}><option value="">所有信源</option>
        {sourceId && !options.some((source) => source.sourceId === sourceId) && <option value={sourceId}>当前信源</option>}
        {options.map((source) => <option value={source.sourceId!} key={source.key}>{source.name}</option>)}
      </select>
      <button type="submit" className="primary">搜索</button>
    </form>
    <MaterialResults key={JSON.stringify([sourceId, term, revision])} {...{ sourceId, term, sources }} />
  </>;
}

function MaterialResults({ sourceId, term, sources }: { sourceId: string; term: string; sources: WorkspaceSource[] }) {
  const params = new URLSearchParams({ limit: "25" });
  if (sourceId) params.set("source_id", sourceId);
  if (term) params.set("q", term);
  const query = useResource<ListItemsResult>(`${routes.items}?${params}`);
  const [extra, setExtra] = useState<ListItemsResult>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const detail = useOpenDetail();
  const items = [...(query.value?.items ?? []), ...(extra?.items ?? [])];
  const next = extra ? extra.nextCursor : query.value?.nextCursor;
  const currentItem = items.find((item) => item.id === selected);
  const names = new Map(sources.map((source) => [source.sourceId, source.name]));

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(undefined);
    params.set("cursor", next);
    try {
      const page = await request<ListItemsResult>(`${routes.items}?${params}`);
      const shown = new Set(items.map((item) => item.id));
      setExtra({ items: [...(extra?.items ?? []), ...page.items.filter((item) => !shown.has(item.id))], nextCursor: page.nextCursor });
    } catch (cause) { setMoreError(errorText(cause)); }
    finally { setLoadingMore(false); }
  }

  return <div className="split-view reader-view">
    <section className="surface" aria-label="素材清单">
      <div className="section-heading"><h2>采集素材</h2>{query.value && items.length > 0 && <span>已显示 {items.length} 条</span>}</div>
      <QueryStatus loading={query.loading} error={query.error} reload={query.reload} />
      {query.value && (items.length ? <ul className="listing">{items.map((item) => <li key={item.id}>
        <button type="button" className="material-row" aria-current={selected === item.id ? "true" : undefined} onClick={() => { setSelected(item.id); detail.reveal(); }}>
          <span className="material-meta"><Indicator>{fidelityLabels[materialFidelity(item)]}</Indicator><span>{names.get(item.sourceId) ?? item.sourceId}</span></span>
          <strong>{item.translation?.title || item.title || item.url}</strong>
          <small>{[item.author, item.publishedAt ? dateLabel(item.publishedAt) : null].filter(Boolean).join(" · ")}</small>
          {item.summary && <span className="row-excerpt">{readableText(item.summary)}</span>}
        </button>
      </li>)}</ul> : <Empty>{term ? "没有找到匹配的素材。" : "这组信源暂时没有入库素材。"}</Empty>)}
      <QueryStatus error={moreError} />
      {next && <div className="list-footer"><button type="button" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "加载中…" : "载入更多"}</button></div>}
    </section>
    <aside className={`surface detail-panel reader${currentItem ? " has-detail" : ""}`} ref={detail.ref} tabIndex={-1} aria-label="素材详情">
      {currentItem ? <MaterialDetail key={currentItem.id} item={currentItem} sourceName={names.get(currentItem.sourceId)} onClose={() => setSelected(undefined)} /> : <Empty>打开一份素材，阅读存档并记录证据。</Empty>}
    </aside>
  </div>;
}

function MaterialDetail({ item, sourceName, onClose }: { item: Item; sourceName?: string; onClose: () => void }) {
  const { id, body, summary } = item;
  const evidence = useResource<EvidenceNote[]>(`${routes.evidence}?${new URLSearchParams({ item_id: id })}`);
  const [editor, setEditor] = useState<"new" | EvidenceNote>();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string>();
  const [showOriginal, setShowOriginal] = useState(false);
  const translation = showOriginal ? undefined : item.translation;
  const text = body?.trim() || summary?.trim();
  const displayText = translation?.body ?? (text ? readableText(text) : "");
  async function remove(note: EvidenceNote) {
    if (!window.confirm("删除这条证据？")) return;
    setDeleting(true);
    setError(undefined);
    try { await request(byId(routes.evidence, note.id), { method: "DELETE" }); evidence.reload(); }
    catch (cause) { setError(errorText(cause)); }
    finally { setDeleting(false); }
  }

  return <>
    <div className="detail-header"><div><Indicator>{fidelityLabels[materialFidelity(item)]}</Indicator><h2>{translation?.title || item.title || item.url}</h2></div>
      <button type="button" className="icon-button" aria-label="关闭素材详情" onClick={onClose}>×</button>
    </div>
    <p className="description">{[sourceName ?? item.sourceId, item.author, item.publishedAt ? dateLabel(item.publishedAt) : null].filter(Boolean).join(" · ")}</p>
    <div className="link-row">
      <ExternalLink href={item.url}>打开原始素材</ExternalLink>
      {item.translation && <button type="button" className="text-button" onClick={() => setShowOriginal(!showOriginal)}>{showOriginal ? "显示中文译文" : "显示英文原文"}</button>}
    </div>
    {displayText
      ? <div className="material-text" tabIndex={0} aria-label={translation ? "中文译文" : "素材存档"}>{displayText}</div>
      : <Empty>请打开原始链接阅读素材。</Empty>}
    <section className="detail-section">
      <div className="section-heading inline"><h3>证据笔记</h3><button className="primary" type="button" onClick={() => setEditor("new")}>记录证据</button></div>
      <QueryStatus loading={evidence.loading} error={evidence.error ?? error} reload={evidence.error ? evidence.reload : undefined} />
      {evidence.value?.length === 0 && <Empty>这份素材还没有证据笔记。</Empty>}
      {evidence.value?.map((note) => <EvidenceCard key={note.id} note={note}>
        <div className="mini-actions"><button type="button" className="text-button" disabled={deleting} onClick={() => setEditor(note)}>编辑</button><button type="button" className="text-button" disabled={deleting || evidence.loading} onClick={() => void remove(note)}>删除</button></div>
      </EvidenceCard>)}
    </section>
    {editor && <EvidenceForm itemId={id} note={editor === "new" ? undefined : editor} onClose={() => setEditor(undefined)} onSaved={() => { setError(undefined); evidence.reload(); setEditor(undefined); }} />}
  </>;
}
