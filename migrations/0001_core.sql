-- 信源表：connector catalog 中的连接器 id + 连接器配置 + 可扩展 meta。
-- meta 是用户自定义扩展字段的落点，后续插入自有字段无需改表结构。
CREATE TABLE IF NOT EXISTS sources (
  id              text PRIMARY KEY,               -- cuid2
  name            text NOT NULL,
  kind            text NOT NULL,                  -- 连接器 id，如 rss / web_list / json_list / x_search / mp_account / external
  config          jsonb NOT NULL DEFAULT '{}',    -- 连接器配置，经连接器 JSON-schema 校验
  meta            jsonb NOT NULL DEFAULT '{}',    -- 用户自定义扩展字段
  tier            text,                           -- 中性可选分级
  interval_minutes integer NOT NULL DEFAULT 60,
  enabled         boolean NOT NULL DEFAULT true,
  cursor          text,                           -- 采集游标（失败不推进位置）
  fail_count      integer NOT NULL DEFAULT 0,
  last_run_at     timestamptz,
  last_success_at timestamptz,
  last_error      text,
  next_fetch_at   timestamptz,                   -- in-process scheduler 的下一次到期时间
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- 采集输出条目（共享 contract，供 HTTP/MCP/下游 Agent 消费）。
-- meta 同样是自定义扩展字段的落点。
CREATE TABLE IF NOT EXISTS items (
  id           text PRIMARY KEY,                  -- cuid2
  source_id    text NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  url          text NOT NULL,
  identity_key text NOT NULL,                     -- dedup identity
  title        text,
  author       text,
  published_at timestamptz,
  body         text,
  summary      text,
  cover_url    text,
  kind         text,
  meta         jsonb NOT NULL DEFAULT '{}',       -- 自定义扩展字段
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_id, identity_key)
);

CREATE INDEX IF NOT EXISTS items_source_id_idx ON items (source_id);
CREATE INDEX IF NOT EXISTS items_published_at_idx ON items (published_at DESC);
