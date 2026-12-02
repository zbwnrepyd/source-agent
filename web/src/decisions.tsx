import { useState } from "react";
import type { FormEvent } from "react";
import { evidenceRoles } from "../../src/contracts/workspace.ts";
import type { DecisionCase, DecisionInput, EvidenceNote, WorkspaceSource } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes, useResource } from "./api.ts";
import { Empty, ExternalLink, Modal, QueryStatus } from "./components.tsx";
import { EvidenceCard } from "./evidence.tsx";
import { distinctMaterials } from "./model.ts";

export function Decisions({ sources }: { sources: WorkspaceSource[] }) {
  const decisions = useResource<DecisionCase[]>(routes.decisions);
  const evidence = useResource<EvidenceNote[]>(routes.evidence);
  const [selected, setSelected] = useState<string>();
  const [editor, setEditor] = useState<"new" | DecisionCase>();
  const current = decisions.value?.find((decision) => decision.id === selected) ?? decisions.value?.[0];
  const notes = evidence.value ?? [];
  const noteMap = new Map(notes.map((note) => [note.id, note]));
  const linked = current?.evidenceIds.flatMap((id) => noteMap.get(id) ?? []) ?? [];
  const names = new Map(sources.map((source) => [source.sourceId, source.name]));

  return <>
    <div className="toolbar decision-toolbar"><button type="button" className="primary" onClick={() => setEditor("new")}><span aria-hidden="true">＋</span> 新建决策</button></div>
    <div className="split-view decision-view">
      <section className="surface" aria-label="决策清单">
        <div className="section-heading"><h2>决策记录</h2>{decisions.value && <span>{decisions.value.length} 条</span>}</div>
        <QueryStatus loading={decisions.loading && !decisions.value} error={decisions.error} reload={decisions.reload} />
        {decisions.value?.length === 0 && <Empty>尚未创建决策记录。</Empty>}
        {decisions.value && decisions.value.length > 0 && <ul className="listing">{decisions.value.map((decision) => <li key={decision.id}>
          <button className="material-row" type="button" aria-current={current?.id === decision.id ? "true" : undefined} onClick={() => setSelected(decision.id)}>
            <strong>{decision.title}</strong>
            <small>{[decision.person, decision.company, decision.decidedAt].filter(Boolean).join(" · ")}</small>
            <span className="row-excerpt">{decision.choice}</span>
          </button>
        </li>)}</ul>}
      </section>
      <section className="surface decision-detail" aria-label="决策详情">
        {current ? <>
          <div className="detail-header"><div><h2>{current.title}</h2>
            <p className="muted compact">{[current.person, current.company, current.decidedAt].filter(Boolean).join(" · ")}</p>
          </div><button type="button" onClick={() => setEditor(current)}>编辑</button></div>
          {current.situation && <div className="decision-fact"><h3>背景</h3><p>{current.situation}</p></div>}
          <div className="decision-fact"><h3>决策</h3><p>{current.choice}</p></div>
          {current.outcome && <div className="decision-fact"><h3>结果</h3><p>{current.outcome}</p></div>}
          <section className="detail-section">
            <div className="section-heading inline"><h3>关联证据</h3>{evidence.value && <span>{distinctMaterials(notes, current.evidenceIds)} 份素材</span>}</div>
            <QueryStatus loading={evidence.loading} error={evidence.error} reload={evidence.reload} />
            {linked.map((note) => <EvidenceCard key={note.id} note={note} sourceName={names.get(note.sourceId)} />)}
          </section>
        </> : <Empty>建立决策记录后，可以在这里查看原始出处。</Empty>}
      </section>
    </div>
    <section className="surface evidence-library" aria-label="证据库">
      <div className="section-heading"><h2>证据库</h2>{evidence.value && <span>{evidence.value.length} 条</span>}</div>
      <QueryStatus loading={evidence.loading} error={evidence.error} reload={evidence.reload} />
      {evidence.value?.length === 0 && <Empty>还没有证据笔记。<a href="#materials">前往素材库</a>记录原文摘录和证据要点。</Empty>}
      {!!evidence.value?.length && <div className="evidence-grid">{evidence.value.map((note) => <EvidenceCard key={note.id} note={note} sourceName={names.get(note.sourceId)} />)}</div>}
    </section>
    {editor && <DecisionForm decision={editor === "new" ? undefined : editor} notes={notes} evidenceLoading={evidence.loading} evidenceError={evidence.error} retryEvidence={evidence.reload} onClose={() => setEditor(undefined)} onSaved={(id) => { setSelected(id); decisions.reload(); setEditor(undefined); }} />}
  </>;
}

function DecisionForm({ decision, notes, evidenceLoading, evidenceError, retryEvidence, onClose, onSaved }: {
  decision?: DecisionCase; notes: EvidenceNote[]; evidenceLoading: boolean; evidenceError?: string;
  retryEvidence: () => void; onClose: () => void; onSaved: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>(decision?.evidenceIds ?? []);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const term = search.trim().toLowerCase();
  const visible = notes.filter((note) => !term || [note.claim, note.excerpt, note.speaker, note.topic, note.itemTitle].some((field) => field?.toLowerCase().includes(term)));
  const total = distinctMaterials(notes, selected);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const body: DecisionInput = {
      title: field("title"), person: field("person"), company: field("company"), decidedAt: field("decidedAt") || null,
      situation: field("situation"), choice: field("choice"), outcome: field("outcome"), evidenceIds: selected,
    };
    if (!body.title || !body.choice || total < 2) { setError("请填写标题和决策，并关联至少两份不同素材的证据。"); return; }
    setBusy(true);
    setError(undefined);
    try {
      const saved = await request<DecisionCase>(decision ? byId(routes.decisions, decision.id) : routes.decisions, { method: decision ? "PUT" : "POST", body });
      onSaved(saved.id);
    } catch (cause) {
      setError(errorText(cause));
    } finally { setBusy(false); }
  }

  return <Modal title={decision ? "编辑决策" : "新建决策"} onClose={onClose} busy={busy}>
    <form className="editor" onSubmit={save}>
      <label>标题<input name="title" defaultValue={decision?.title} required /></label>
      <div className="form-row three">
        <label>人物<input name="person" defaultValue={decision?.person} /></label>
        <label>公司<input name="company" defaultValue={decision?.company} /></label>
        <label>决策日期<input name="decidedAt" type="date" defaultValue={decision?.decidedAt ?? ""} /></label>
      </div>
      <label>决策<textarea name="choice" rows={3} defaultValue={decision?.choice} required /></label>
      <label>背景<textarea name="situation" rows={2} defaultValue={decision?.situation} /></label>
      <label>结果<textarea name="outcome" rows={2} defaultValue={decision?.outcome} /></label>
      <fieldset className="evidence-picker">
        <legend>关联证据</legend>
        <p className="muted compact" aria-live="polite">已选 {selected.length} 条证据，来自 {total} 份素材。至少需要两份不同素材。</p>
        <QueryStatus loading={evidenceLoading} error={evidenceError} reload={retryEvidence} />
        {!!notes.length && <input type="search" aria-label="搜索证据" placeholder="搜索证据" value={search} onChange={(event) => setSearch(event.target.value)} />}
        {!notes.length && !evidenceLoading && !evidenceError && <p className="muted">请先在素材库记录证据。</p>}
        {!!notes.length && !visible.length && <p className="muted">没有匹配的证据。</p>}
        <div className="picker-options">{visible.map((note) => <div className="picker-row" key={note.id}>
          <label><input type="checkbox" checked={selected.includes(note.id)} onChange={(event) => {
            const checked = event.target.checked;
            setSelected((ids) => checked ? [...ids, note.id] : ids.filter((id) => id !== note.id));
          }} /><span><strong>{note.claim}</strong><small>{note.topic} · {evidenceRoles[note.role]}</small></span></label>
          <ExternalLink href={note.itemUrl}>{note.itemTitle || "原始素材"}</ExternalLink>
        </div>)}</div>
      </fieldset>
      <QueryStatus error={error} />
      <div className="form-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary" type="submit" disabled={busy || total < 2}>{busy ? "保存中…" : "保存决策"}</button></div>
    </form>
  </Modal>;
}
