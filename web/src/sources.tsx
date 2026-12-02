import { useState } from "react";
import type { PreviewResult, CollectRunSummary } from "../../src/contracts/connector.ts";
import type { WorkspaceSource, CollectionCounts } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes } from "./api.ts";
import { Empty, ExternalLink, Indicator, QueryStatus, useOpenDetail } from "./components.tsx";
import { dateLabel, intervalLabel, kindLabels, sourceLabels, sourceState } from "./model.ts";
import { SourceForm } from "./source-form.tsx";

const counts = [
  ["found", "候选"], ["admitted", "通过筛选"], ["created", "新入库"], ["duplicated", "已入库"],
] as const;
const statusOptions = ["all", "pending", "active", "paused", "external"] as const;

export function Sources({ query, onMaterials }: {
  query: { value?: WorkspaceSource[]; loading: boolean; error?: string; reload: () => void };
  onMaterials: (sourceId: string) => void;
}) {
  const [filter, setFilter] = useState<(typeof statusOptions)[number]>("all");
  const [failedOnly, setFailedOnly] = useState(false);
  const [group, setGroup] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string | null>();
  const [editor, setEditor] = useState<"create" | "edit">();
  const detail = useOpenDetail();
  const sources = query.value ?? [];
  const groups = [...new Set(sources.map((source) => source.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const term = search.trim().toLowerCase();
  const available = sources.filter((source) => (!failedOnly || source.lastError) && (!group || source.group === group) &&
    (!term || [source.name, source.description, source.material, source.group].some((value) => value.toLowerCase().includes(term))));
  const visible = available.filter((source) => filter === "all" || sourceState(source) === filter);

  const selectedSource = selected === undefined ? visible[0] : sources.find((source) => source.key === selected);

  return <>
    <div className="toolbar">
      <div className="source-filters" role="group" aria-label="信源状态">
        {statusOptions.map((key) => <button type="button" key={key} aria-pressed={filter === key} onClick={() => { if (filter !== key) { setFilter(key); setSelected(undefined); } }}>{key === "all" ? "全部" : sourceLabels[key]}{key === "all" && query.value && <span>{available.length}</span>}</button>)}
      </div>
      <div className="toolbar-actions">
        <label className="source-error-filter"><input type="checkbox" checked={failedOnly} onChange={(event) => { setFailedOnly(event.target.checked); setSelected(undefined); }} />仅看最近采集失败</label>
        <button type="button" disabled={query.loading} onClick={query.reload}>刷新</button>
        <button type="button" className="primary" onClick={() => setEditor("create")}><span aria-hidden="true">＋</span> 手动添加信源</button>
      </div>
    </div>
    <div className="split-view">
      <section className="surface" aria-label="信源清单">
        <div className="list-toolbar">
          <label className="search"><span aria-hidden="true"/><input type="search" aria-label="搜索信源" placeholder="搜索信源" value={search} onChange={(event) => { setSearch(event.target.value); setSelected(undefined); }} /></label>
          <select aria-label="筛选分组" value={group} onChange={(event) => { setGroup(event.target.value); setSelected(undefined); }}><option value="">所有分组</option>{groups.map((group) => <option key={group}>{group}</option>)}</select>
        </div>
        <QueryStatus loading={query.loading && !query.value} error={query.error} reload={query.reload} />
        {query.value && (visible.length ? <>
          <div className="source-list-head" aria-hidden="true"><span>信源 / 分组</span><span>信源状态</span><span>采集间隔</span><span>最近采集</span></div>
          <ul className="listing">
            {visible.map((source) => {
              const state = sourceState(source);
              return <li key={source.key}><button type="button" className="source-row" aria-current={selectedSource?.key === source.key ? "true" : undefined} onClick={() => { setSelected(source.key); detail.reveal(); }}>
                <span className="source-name"><strong>{source.name}</strong><small>{source.group || "未分组"}{source.material && <> · {source.material}</>}</small></span>
                <Indicator tone={state}>{sourceLabels[state]}</Indicator>
                <span className="interval" aria-label={`采集间隔 ${source.kind === "external" ? "不适用" : intervalLabel(source.intervalMinutes)}`}>{source.kind === "external" ? "—" : intervalLabel(source.intervalMinutes)}</span>
                <span className="source-last-run">
                  <time aria-label={`最近采集 ${dateLabel(source.lastRunAt, true)}`} dateTime={source.lastRunAt ?? undefined}>{dateLabel(source.lastRunAt, true)}</time>
                  {source.lastError && <Indicator tone="error">采集失败</Indicator>}
                </span>
              </button></li>;
            })}
          </ul>
        </> : <Empty>{sources.length ? "没有符合筛选条件的信源。" : "目录中还没有信源。"}</Empty>)}
      </section>
      <aside className={`surface detail-panel${selectedSource ? " has-detail" : ""}`} ref={detail.ref} tabIndex={-1} aria-label="信源详情">
        {selectedSource ? <SourceDetail key={selectedSource.key} source={selectedSource} reload={() => { setSelected(selectedSource.key); query.reload(); }} refreshing={query.loading} close={() => setSelected(null)} edit={() => setEditor("edit")} onMaterials={onMaterials} /> : <Empty>选择一个信源，查看详情和采集操作。</Empty>}
      </aside>
    </div>
    {editor && <SourceForm source={editor === "edit" ? selectedSource : undefined} onClose={() => setEditor(undefined)} onSaved={() => { query.reload(); setEditor(undefined); }} />}
  </>;
}

function SourceDetail({ source, close, edit, reload, refreshing, onMaterials }: {
  source: WorkspaceSource; close: () => void; edit: () => void; reload: () => void; refreshing: boolean; onMaterials: (sourceId: string) => void;
}) {
  const [action, setAction] = useState<string>();
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [preview, setPreview] = useState<PreviewResult>();
  const [collection, setCollection] = useState<CollectionCounts>();
  const { sourceId } = source;
  const state = sourceState(source);

  async function run(operation: "preview" | "import" | "collect" | "pause" | "resume") {
    setAction(operation);
    setError(undefined);
    setMessage(undefined);
    try {
      if (operation === "preview") {
        setPreview(undefined);
        setPreview(await request<PreviewResult>(`${byId(routes.sources, source.key)}/preview`, { method: "POST" }));
      } else if (operation === "import") {
        await request(`${byId(routes.sources, source.key)}/import`, { method: "POST" });
        setMessage("信源已添加。");
        reload();
      } else if (sourceId) {
        const summary = await request<CollectRunSummary>(`${byId(routes.sourceRecords, sourceId)}/${operation}`, { method: "POST" });
        if (operation === "collect") { setCollection(summary); setMessage("采集完成。"); }
        if (operation === "pause") setMessage("自动采集已关闭。");
        if (operation === "resume") setMessage("自动采集已开启。");
        reload();
      }
    } catch (cause) {
      setError(errorText(cause));
      if (operation === "collect") { setCollection(undefined); reload(); }
    } finally {
      setAction(undefined);
    }
  }

  const lastCollection = collection ?? source.lastCollection;
  const disabled = Boolean(action) || refreshing;
  return <>
    <div className="detail-header">
      <div><Indicator tone={state}>{sourceLabels[state]}</Indicator><h2>{source.name}</h2></div>
      <button type="button" className="icon-button" aria-label="关闭信源详情" onClick={close}>×</button>
    </div>
    {source.description && <p className="description">{source.description}</p>}
    <dl className="facts">
      <div><dt>连接器</dt><dd>{kindLabels[source.kind] ?? source.kind}</dd></div>
      <div><dt>分组</dt><dd>{source.group || "—"}</dd></div>
      <div><dt>可采素材</dt><dd>{source.material || "—"}</dd></div>
      <div><dt>采集间隔</dt><dd>{intervalLabel(source.intervalMinutes)}</dd></div>
      <div><dt>最近运行</dt><dd>{dateLabel(source.lastRunAt, true)}</dd></div>
      <div><dt>最近成功</dt><dd>{dateLabel(source.lastSuccessAt, true)}</dd></div>
      <div><dt>下次自动采集</dt><dd>{dateLabel(source.nextFetchAt, true)}</dd></div>
      <div><dt>最新素材发布</dt><dd>{dateLabel(source.latestPublishedAt, true)}</dd></div>
    </dl>
    <div className="link-row"><ExternalLink href={source.homepage}>信源主页</ExternalLink><ExternalLink href={source.sampleUrl}>样本</ExternalLink>{sourceId && <button type="button" className="text-button" onClick={() => onMaterials(sourceId)}>查看素材 →</button>}</div>
    <div className="detail-actions">
      {sourceId ? <>{source.kind !== "external" && <>
        <button type="button" className="primary" disabled={disabled || !source.enabled} onClick={() => void run("collect")}>立即采集</button>
        <button type="button" disabled={disabled} onClick={() => void run(source.enabled ? "pause" : "resume")}>{source.enabled ? "关闭自动采集" : "开启自动采集"}</button>
      </>}
        <button type="button" disabled={disabled} onClick={edit}>编辑</button></>
        : <button type="button" className="primary" disabled={disabled} onClick={() => void run("import")}>添加此信源</button>}
      {source.kind !== "external" && <button type="button" disabled={disabled} onClick={() => void run("preview")}>预览可采内容</button>}
    </div>
    {state === "paused" && <p className="muted compact">开启自动采集后可立即采集。</p>}
    {source.archive && <p className="muted compact">归档型信源</p>}
    {action && <p className="message" role="status">正在处理，请稍候…</p>}
    {message && <p className="message success" role="status">{message}</p>}
    <QueryStatus error={error ?? source.lastError ?? undefined} />
    {lastCollection && <section className="detail-section"><h3>上次成功采集</h3><dl className="collection-counts">{counts.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{lastCollection[key]}</dd></div>)}</dl></section>}
    {preview && <section className="detail-section"><h3>可采内容预览 <span>{preview.candidates.length}</span></h3>
      {preview.warnings.map((warning, index) => <p className="message warning" key={`${index}-${warning}`}>{warning}</p>)}
      {preview.candidates.length ? <ul className="preview-list">{preview.candidates.map((item, index) => <li key={`${index}-${item.url}`}>
        <ExternalLink href={item.url}>{item.title || item.url}</ExternalLink>
        <small>{[item.author, item.publishedAt ? dateLabel(item.publishedAt) : null].filter(Boolean).join(" · ")}</small>
        {item.summary && <p><strong>来源简介</strong> {item.summary}</p>}
      </li>)}</ul> : <Empty>本次预览未找到可采内容。</Empty>}
    </section>}
  </>;
}
