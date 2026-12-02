-- 付费调用先保存回执与尝试，再发请求；逻辑请求唯一键用于复用已保存的响应。
CREATE TABLE IF NOT EXISTS receipts (
  id           bigserial PRIMARY KEY,
  logical_key  text NOT NULL UNIQUE,
  service      text NOT NULL,
  model        text,
  purpose      text NOT NULL,
  subject      text,
  status       text NOT NULL CHECK (status IN ('pending', 'received', 'completed', 'failed', 'unknown')),
  request      jsonb NOT NULL DEFAULT '{}',
  response     jsonb,
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  error        text,
  request_id   text,
  usage        jsonb,
  cost         numeric,
  currency     text,
  cost_basis   text CHECK (cost_basis IN ('actual', 'estimated')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  received_at  timestamptz,
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS receipt_attempts (
  id          bigserial PRIMARY KEY,
  receipt_id  bigint NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
  attempt     integer NOT NULL CHECK (attempt > 0),
  service     text NOT NULL,
  model       text,
  status      text NOT NULL CHECK (status IN ('pending', 'received', 'failed', 'unknown')),
  origin      text NOT NULL DEFAULT 'live',
  request_id  text,
  usage       jsonb,
  cost        numeric,
  currency    text,
  cost_basis  text CHECK (cost_basis IN ('actual', 'estimated')),
  error       text,
  latency_ms  integer CHECK (latency_ms >= 0),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (receipt_id, attempt)
);

CREATE INDEX IF NOT EXISTS receipt_attempts_live_budget_idx
  ON receipt_attempts (service, started_at) WHERE origin = 'live';

-- 不自动授予额度；每个 service 必须明确配置，缺行或任一窗口为 0 均拒绝新请求。
CREATE TABLE IF NOT EXISTS budgets (
  service    text PRIMARY KEY,
  per_minute integer NOT NULL CHECK (per_minute >= 0),
  per_hour   integer NOT NULL CHECK (per_hour >= 0),
  per_day    integer NOT NULL CHECK (per_day >= 0)
);

CREATE TABLE IF NOT EXISTS settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
