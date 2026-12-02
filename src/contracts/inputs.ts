// HTTP、MCP 与 Collector 共用的输入边界；连接器配置语义由引擎校验。
import { z } from "zod";

const nonemptyString = z.string().trim().min(1);
const isoDateTime = z.iso.datetime({ offset: true }).refine((value) => {
  const year = new Date(value).getUTCFullYear();
  const offset = /[+-](\d{2}):\d{2}$/.exec(value);
  // PostgreSQL 不接受 year 0000 或 >=16 小时的偏移。只校验，不重新格式化微秒游标。
  return !value.startsWith("0000-") && year >= 1 && year <= 9999 && (!offset || Number(offset[1]) < 16);
}, "must be a database-compatible ISO timestamp");
const httpUrl = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}, "must be an HTTP(S) URL");

export const sourceInputSchema = z.object({
  id: nonemptyString.optional(),
  name: nonemptyString,
  kind: nonemptyString,
  config: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()).optional(),
  tier: z.string().nullable().optional(),
  intervalMinutes: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});

export const externalItemSchema = z.object({
  sourceId: nonemptyString,
  url: httpUrl,
  title: z.string().optional(),
  author: z.string().optional(),
  publishedAt: isoDateTime.optional(),
  body: z.string().optional(),
  summary: z.string().optional(),
  coverUrl: z.string().optional(),
  kind: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  identityKey: z.string().optional(),
});

export const externalItemsSchema = z.array(externalItemSchema);

// 沿用已返回给客户端的 ISO 时间|条目 id 协议，拒绝会落入无效 SQL 的游标。
const itemCursor = z.string().refine((cursor) => {
  const parts = cursor.split("|");
  return parts.length === 2
    && isoDateTime.safeParse(parts[0]).success
    && nonemptyString.safeParse(parts[1]).success;
}, "must contain a valid ISO timestamp and item id separated by |");

export const listItemsQuerySchema = z.object({
  sourceId: nonemptyString.optional(),
  q: nonemptyString.max(200).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  cursor: itemCursor.optional(),
});
