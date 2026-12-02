import { useCallback, useEffect, useState } from "react";

const root = "/api/v1";
export const routes = {
  sources: `${root}/workspace/sources`,
  items: `${root}/items`,
  evidence: `${root}/workspace/evidence`,
  decisions: `${root}/workspace/decisions`,
  sourceRecords: `${root}/sources`,
};

export function byId(path: string, id: string) {
  return `${path}/${encodeURIComponent(id)}`;
}

export async function request<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const { method, body, signal } = options;
  const response = await fetch(path, {
    method, signal,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (typeof result?.error === "string" && result.error) throw new Error(result.error);
  if (!response.ok || result === null) throw new Error(`请求失败（HTTP ${response.status}）`);
  return result as T;
}

export function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : "发生未知错误";
}

interface Query<T> {
  path: string;
  value?: T;
  error?: string;
  loading: boolean;
}

export function useResource<T>(path: string) {
  const [query, setQuery] = useState<Query<T>>({ path, loading: true });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((previous) => previous + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setQuery((previous) => previous.path === path ? { path, value: previous.value, loading: true } : { path, loading: true });
    request<T>(path, { signal }).then((value) => {
      if (!signal.aborted) setQuery({ path, value, loading: false });
    }).catch((cause) => {
      if (!signal.aborted) {
        setQuery((previous) => ({ path, value: previous.value, error: errorText(cause), loading: false }));
      }
    });
    return () => controller.abort();
  }, [path, revision]);

  return {
    ...(query.path === path ? query : { path, loading: true } as Query<T>),
    reload,
  };
}
