// Dajiala 的 provider 已保留，但分页、回填和计费窗口尚未接入独立采集器。
import type { SourceRow } from "./types.ts";

export async function fetchMpAccount(_source: SourceRow): Promise<never> {
  throw new Error("mp_account is not implemented; use an external source with POST /api/ingest/items");
}
