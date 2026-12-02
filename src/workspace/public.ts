import { isIP } from "node:net";
import { isBlockedAddress } from "../lib/url.ts";

export function publicLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (isIP(host) ? isBlockedAddress(host) : !host.includes(".") || /\.(localhost|local|internal|test|invalid|example)$|\.home\.arpa$/i.test(host)) return null;
  const sensitiveKey = /token|secret|password|authorization|signature|credential|api[-_]?key|^key$/i;
  for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
    if ([...params.keys()].some((key) => sensitiveKey.test(key))) return null;
  }
  return url.href;
}

export function publicCollectionError(message: string): string {
  const status = /\bHTTP ([45]\d{2})\b/i.exec(message)?.[1];
  if (status) return `信源返回 HTTP ${status}`;
  if (/^Budget for .+ exhausted \(/.test(message)) return "付费采集额度不可用，检查额度或服务配置";
  if (/\b(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/.test(message)) return "无法连接信源，请稍后重试";
  if (/\bblocked (?:private address|protocol|host)\b/i.test(message)) return "信源地址未通过网络访问校验";
  if (/no items matched|no items mapped/i.test(message)) return "没有解析到条目，请检查信源页面或解析规则";
  if (/not an RSS\/Atom document|feed parse error/i.test(message)) return "无法解析 RSS 或 Atom 订阅";
  if (/not implemented/i.test(message)) return "该连接器暂不支持主动采集";
  return "采集失败，请检查信源配置后重试";
}
