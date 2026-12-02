import type { Item } from "../../src/contracts/item.ts";
import type { EvidenceNote, WorkspaceSource } from "../../src/contracts/workspace.ts";

export const sourceLabels = {
  pending: "可添加",
  active: "自动采集已开启",
  paused: "自动采集已关闭",
  external: "外部推送",
} as const;

export function sourceState(source: Pick<WorkspaceSource, "sourceId" | "kind" | "enabled">) {
  if (!source.sourceId) return "pending";
  if (source.kind === "external") return "external";
  return source.enabled ? "active" : "paused";
}

export const kindLabels: Record<string, string> = {
  rss: "RSS",
  web_list: "网页列表",
  json_list: "JSON 列表",
  x_search: "X 搜索",
  mp_account: "微信公众号",
  external: "外部推送",
};

export const fidelityLabels = { body: "有正文", summary: "仅有来源简介", link: "仅链接" } as const;

export function intervalLabel(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return `${minutes} 分钟`;
}

export function materialFidelity(item: Pick<Item, "body" | "summary">) {
  if (item.body?.trim()) return "body";
  return item.summary?.trim() ? "summary" : "link";
}

export function distinctMaterials(notes: Pick<EvidenceNote, "id" | "itemIdentityKey">[], ids: string[]) {
  const selected = new Set(ids);
  return new Set(notes.filter((note) => selected.has(note.id)).map((note) => note.itemIdentityKey)).size;
}

const dateFormatter = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
const timeFormatter = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false });

export function dateLabel(value: string | null | undefined, includeTime = false) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : (includeTime ? timeFormatter : dateFormatter).format(date);
}

export function safeUrl(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return ["https:", "http:"].includes(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}
