// 连接器目录：内置 6 个连接器，每个包装一个 AIHOT reader。
//
// 这里只做「读一次」的薄适配；采集状态机（dedup / cursor / admission / 退避 /
// 预算）在 impl.ts 里，不在这里。新增连接器 = 写一个 read 函数 + 注册一条定义。
//
// read 接收 AIHOT 的 SourceRow（对象 cursor），返回 AIHOT Candidate[] + 需要引擎
// 记住的游标片段 + 付费回执 id。对外的「瘦身 Candidate / SourceRecord」转换由
// impl.ts 在边界完成，目录本身直接使用 AIHOT 的原生类型。

import type { SourceRow, Candidate } from "../connectors/types.ts";
import { fetchRss } from "../connectors/rss.ts";
import { fetchWebList } from "../connectors/web-list.ts";
import { fetchJsonList } from "../connectors/json-list.ts";
import { fetchXSearch } from "../connectors/x.ts";
import { fetchMpAccount } from "../connectors/mp.ts";

export interface ConnectorRead {
  candidates: Candidate[];
  /** 连接器需要引擎记住的增量状态，合并进 sources.cursor 对象。 */
  cursorFragment?: Record<string, unknown>;
  /** 本次读取产生的付费回执 id（X 搜索 / 公众号），成功入库后由引擎 completeReceipt。 */
  paidReceiptIds?: number[];
}

export interface Connector {
  id: string;
  label: string;
  description: string;
  /** 依赖的付费 provider id（仅用于元信息与后续预算展示，不参与 key-gating 判定）。 */
  paidProviders?: string[];
  read: (source: SourceRow, opts?: { force?: boolean; xSince?: string }) => Promise<ConnectorRead>;
}

const rssConnector: Connector = {
  id: "rss",
  label: "RSS",
  description: "RSS 2.0 / Atom / RDF 订阅源，带 ETag / Last-Modified 增量。",
  async read(source, opts) {
    const rss = await fetchRss(source, { force: opts?.force });
    return {
      candidates: rss.candidates,
      cursorFragment: rss.notModified ? undefined : { rss: rss.validator },
    };
  },
};

const webListConnector: Connector = {
  id: "web_list",
  label: "网页列表",
  description: "从 HTML / Markdown / 更新日志页解析链接列表（itemSelector / linkSelector）。",
  async read(source) {
    return { candidates: await fetchWebList(source) };
  },
};

const jsonListConnector: Connector = {
  id: "json_list",
  label: "JSON 列表",
  description: "从 JSON 接口（或 HTML 内嵌 JSON）解析条目，支持路径模板与自定义请求。",
  async read(source) {
    return { candidates: await fetchJsonList(source) };
  },
};

const xConnector: Connector = {
  id: "x_search",
  label: "X 搜索",
  description: "按 query 搜索 X 帖子（SocialData），用 lastTweetId 水位线增量。",
  paidProviders: ["socialdata"],
  async read(source, opts) {
    const x = await fetchXSearch(source, opts?.xSince);
    return {
      candidates: x.candidates,
      paidReceiptIds: x.receiptIds,
      cursorFragment: { lastTweetId: x.lastId, xBacklog: x.backlog },
    };
  },
};

const mpConnector: Connector = {
  id: "mp_account",
  label: "公众号",
  description: "微信公众号账号（尚未实现分页与计费编排；采集返回明确错误，可通过 external 接收外部推送）。",
  paidProviders: ["dajiala"],
  async read(source) {
    return { candidates: await fetchMpAccount(source) };
  },
};

const externalConnector: Connector = {
  id: "external",
  label: "外部推送",
  description: "只接收外部推送（POST /api/ingest/items），不主动采集。",
  async read() {
    return { candidates: [] };
  },
};

const CATALOG: Connector[] = [
  rssConnector,
  webListConnector,
  jsonListConnector,
  xConnector,
  mpConnector,
  externalConnector,
];

export function listConnectors(): Connector[] {
  return CATALOG;
}

export function getConnector(id: string): Connector | undefined {
  return CATALOG.find((c) => c.id === id);
}
