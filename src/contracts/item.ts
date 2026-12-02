// 采集输出条目（共享 contract，供 HTTP / MCP / 下游 Agent 消费）。

export interface ArticleTranslation {
  title: string;
  body: string;
}

export interface Item {
  id: string;
  sourceId: string;
  url: string;
  identityKey: string; // dedup identity
  title: string | null;
  author: string | null;
  publishedAt: string | null; // ISO
  body: string | null;
  translation?: ArticleTranslation;
  summary: string | null;
  coverUrl: string | null;
  kind: string | null;
  meta: Record<string, unknown>; // 自定义扩展字段
  firstSeenAt: string;
  createdAt: string;
}

export interface ListItemsResult {
  items: Item[];
  nextCursor: string | null;
}
