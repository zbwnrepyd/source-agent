import { useState } from "react";
import type { FormEvent } from "react";
import { decisionTopics, evidenceRoles } from "../../src/contracts/workspace.ts";
import type { EvidenceInput, EvidenceNote } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes } from "./api.ts";
import { ExternalLink, Indicator, Modal, QueryStatus } from "./components.tsx";

export function EvidenceCard({ note, sourceName, children }: { note: EvidenceNote; sourceName?: string; children?: React.ReactNode }) {
  return <article className="evidence-card">
    <div className="tag-row"><Indicator>{evidenceRoles[note.role]}</Indicator><span>{note.topic}</span></div>
    <h3>{note.claim}</h3>
    <blockquote>{note.excerpt}</blockquote>
    {(note.speaker || note.locator) && <p className="muted compact">{[note.speaker, note.locator].filter(Boolean).join(" · ")}</p>}
    <div className="evidence-footer">
      <span>{sourceName && <small>{sourceName}</small>}<ExternalLink href={note.itemUrl}>{note.itemTitle || "原始素材"}</ExternalLink></span>
      {children}
    </div>
  </article>;
}

export function EvidenceForm({ itemId, note, onClose, onSaved }: { itemId: string; note?: EvidenceNote; onClose: () => void; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const body: EvidenceInput = {
      itemId, topic: field("topic") as EvidenceInput["topic"], role: field("role") as EvidenceInput["role"],
      speaker: field("speaker"), locator: field("locator"), excerpt: field("excerpt"), claim: field("claim"),
    };
    if (!body.excerpt || !body.claim) { setError("请填写原文摘录和证据要点。"); return; }
    setBusy(true);
    setError(undefined);
    try {
      await request(note ? byId(routes.evidence, note.id) : routes.evidence, { method: note ? "PUT" : "POST", body });
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally { setBusy(false); }
  }

  return <Modal title={note ? "编辑证据" : "记录证据"} onClose={onClose} busy={busy}>
    <form className="editor" onSubmit={save}>
      <div className="form-row">
        <label>决策主题<select name="topic" required defaultValue={note?.topic ?? ""}><option value="" disabled>选择主题</option>{decisionTopics.map((topic) => <option key={topic}>{topic}</option>)}</select></label>
        <label>证据类型<select name="role" required defaultValue={note?.role ?? ""}><option value="" disabled>选择类型</option>{Object.entries(evidenceRoles).map(([role, label]) => <option key={role} value={role}>{label}</option>)}</select></label>
      </div>
      <div className="form-row">
        <label>发言人<input name="speaker" defaultValue={note?.speaker} /></label>
        <label>原文位置<input name="locator" placeholder="时间戳、页码或段落" defaultValue={note?.locator} /></label>
      </div>
      <label>原文摘录<textarea name="excerpt" rows={4} required defaultValue={note?.excerpt} /></label>
      <label>证据要点<textarea name="claim" rows={3} required defaultValue={note?.claim} /></label>
      <QueryStatus error={error} />
      <div className="form-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary" disabled={busy} type="submit">{busy ? "保存中…" : "保存证据"}</button></div>
    </form>
  </Modal>;
}
