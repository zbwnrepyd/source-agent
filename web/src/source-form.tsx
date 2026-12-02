import { useState } from "react";
import type { FormEvent } from "react";
import type { WorkspaceSource } from "../../src/contracts/workspace.ts";
import { byId, errorText, request, routes } from "./api.ts";
import { Modal, QueryStatus } from "./components.tsx";
import { kindLabels, safeUrl } from "./model.ts";

export function SourceForm({ source, onClose, onSaved }: { source?: WorkspaceSource; onClose: () => void; onSaved: (key?: string) => void }) {
  const [kind, setKind] = useState("rss");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const editing = Boolean(source);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const description = field("description");
    const group = field("group");
    const intervalMinutes = Number(field("intervalMinutes"));
    setBusy(true);
    setError(undefined);
    try {
      if (source) {
        await request(byId(routes.sources, source.key), { method: "PATCH", body: { description, group, intervalMinutes } });
        onSaved(source.key);
        return;
      }
      let config: Record<string, unknown> = {};
      if (kind === "rss") {
        const feedUrl = safeUrl(field("feedUrl"));
        if (!feedUrl) throw new Error("请输入有效的 HTTP 或 HTTPS 订阅链接。");
        config = { feedUrl };
      } else if (field("config")) {
        let parsed: unknown;
        try { parsed = JSON.parse(field("config")); } catch { throw new Error("连接器配置必须是有效的 JSON 对象。"); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("连接器配置必须是 JSON 对象。");
        config = parsed as Record<string, unknown>;
      }
      await request(routes.sourceRecords, { method: "POST", body: { kind, config, name: field("name"), meta: { description, group }, intervalMinutes, enabled: false } });
      onSaved();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={editing ? "编辑信源" : "添加信源"} onClose={onClose} busy={busy}>
    <form className="editor" onSubmit={save}>
      {!editing && <><label>名称<input name="name" required /></label>
        <label>连接器<select name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>{Object.entries(kindLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        {kind === "rss" ? <label>RSS 订阅链接<input name="feedUrl" type="url" placeholder="https://" required /></label>
          : <label>连接器配置（JSON）<textarea name="config" rows={4} placeholder='{}' spellCheck={false} /></label>}
      </>}
      <label>描述<textarea name="description" maxLength={500} rows={3} defaultValue={source?.description} /></label>
      <div className="form-row">
        <label>分组<input name="group" maxLength={80} defaultValue={source?.group} /></label>
        <label>采集间隔（分钟）<input name="intervalMinutes" type="number" min={1} max={525600} step={1} required defaultValue={source?.intervalMinutes ?? 1440} /></label>
      </div>
      <QueryStatus error={error} />
      <div className="form-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary" type="submit" disabled={busy}>{busy ? "保存中…" : editing ? "保存" : "添加信源"}</button></div>
    </form>
  </Modal>;
}
