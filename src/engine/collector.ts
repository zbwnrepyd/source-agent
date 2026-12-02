// 采集引擎门面，供 HTTP、MCP 和调度器调用。
import type { SourceRecord, PreviewResult, CollectRunSummary } from "../contracts/connector.ts";
import type { ListItemsResult } from "../contracts/item.ts";
export type { PreviewResult, CollectRunSummary } from "../contracts/connector.ts";
export type { ListItemsResult } from "../contracts/item.ts";

// 创建 / 更新信源的输入（id 省略则新建）。
export interface SourceInput {
  id?: string;
  name: string;
  kind: string;                       // 连接器 id
  config: Record<string, unknown>;    // 校验支持的配置键、必要地址和部分值约束
  meta?: Record<string, unknown>;     // 用户自定义扩展字段
  tier?: string | null;
  intervalMinutes?: number;
  enabled?: boolean;
}

// 每源健康信息。
export interface SourceHealth {
  sourceId: string;
  name: string;
  kind: string;
  enabled: boolean;
  failCount: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export interface ListItemsQuery {
  sourceId?: string;
  q?: string;
  limit?: number;
  cursor?: string;
}

// 外部推送条目（POST /api/ingest/items）。sourceId 必须引用已存在的信源；
// 这是「上级 Agent 往本 Agent 条目库推数据」的边界，不是创建信源。
export interface ExternalItemInput {
  sourceId: string;
  url: string;
  title?: string;
  author?: string;
  publishedAt?: string; // ISO 时间戳
  body?: string;
  summary?: string;
  coverUrl?: string;
  kind?: string;
  meta?: Record<string, unknown>;
  /** 可选显式去重键；缺省按 url 推导（同源同 url 判重）。 */
  identityKey?: string;
}

export interface IngestResult {
  accepted: number;      // 新入库条目数
  duplicated: number;    // 判重跳过数
  itemIds: string[];     // 本次涉及（新建）的条目 id
}

export interface Collector {
  listSources(): Promise<SourceRecord[]>;
  getSource(id: string): Promise<SourceRecord | null>;
  upsertSource(input: SourceInput): Promise<SourceRecord>;
  deleteSource(id: string): Promise<void>;
  pauseSource(id: string): Promise<void>;
  resumeSource(id: string): Promise<void>;
  preview(input: SourceInput, options?: { preferBodyHtml?: boolean }): Promise<PreviewResult>;
  collect(sourceId: string): Promise<CollectRunSummary>;
  listItems(q: ListItemsQuery): Promise<ListItemsResult>;
  health(): Promise<SourceHealth[]>;
  ingestItems(input: ExternalItemInput[]): Promise<IngestResult>;
}
