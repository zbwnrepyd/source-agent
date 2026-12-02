// Connector catalog 契约。
// 连接器只声明"我读什么、配置长什么样、怎么读一次"，采集状态机
// （dedup / cursor / admission / 退避 / 预算）不在这里，而在 collect 引擎里。
// 这样新增连接器 = 写一个 read 函数 + 注册一条定义，无需触碰状态机。

export interface ConnectorConfigSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

// 一条候选条目：已含判定字段，但尚未判重、尚未入库。
export interface Candidate {
  url: string;
  title?: string;
  author?: string;
  publishedAt?: string; // ISO 时间戳，可缺，由详情页补
  body?: string;        // 已抽取正文（可选）
  summary?: string;
  coverUrl?: string;
  kind?: string;
  meta?: Record<string, unknown>; // 连接器附带的原始元数据
}

export interface PreviewResult {
  candidates: Candidate[];
  cursor?: string;
  warnings: string[];
}

export interface CollectionCounts {
  found: number;
  admitted: number;
  created: number;
  duplicated: number;
}

export interface CollectRunSummary extends CollectionCounts {
  sourceId: string;
  startedAt: string;
  finishedAt: string;
  error: string | null;
}

// 数据库里的信源记录（瘦身后 + 可扩展 meta）。
export interface SourceRecord {
  id: string;
  name: string;
  kind: string;                      // 连接器 id
  config: Record<string, unknown>;   // 校验支持的配置键、必要地址和部分值约束
  meta: Record<string, unknown>;     // 用户自定义扩展字段
  tier: string | null;
  intervalMinutes: number;
  enabled: boolean;
  cursor: string | null;             // JSON 字符串（对象 cursor），引擎内部解析
  failCount: number;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
}
