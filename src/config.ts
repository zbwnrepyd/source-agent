import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function str(name: string, fallback: string): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}
function int(name: string, fallback: number): number {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : Number(v);
}

export const config = {
  databaseUrl: str("DATABASE_URL", "postgres://127.0.0.1:5432/source_agent"),
  apiHost: str("API_HOST", "127.0.0.1"),
  apiPort: int("API_PORT", 3001),

  // 推送条目边界鉴权（留空则关闭鉴权）
  ingestToken: str("INGEST_TOKEN", ""),
};

export type CredentialGroup = "collectors" | "integrations" | "auth";

// Providers ask for their key by its environment name (JINA_API_KEY, DAJIALA_KEY, GITHUB_TOKEN, …); a
// credential is "off" when the variable is unset or empty. `group` is kept so call sites read the same as
// AIHOT and can later move to a credentials file without changing their call.
export function credential(_group: CredentialGroup, name: string): string | null {
  const v = process.env[name];
  return v === undefined || v === "" ? null : v;
}
