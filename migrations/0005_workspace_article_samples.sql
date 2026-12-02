CREATE TABLE IF NOT EXISTS workspace_source_article_samples (
  source_key text PRIMARY KEY,
  articles jsonb NOT NULL,
  checked_at timestamptz NOT NULL,
  message text
);

CREATE INDEX IF NOT EXISTS items_workspace_article_candidates_idx
  ON items (source_id, published_at DESC NULLS LAST, first_seen_at DESC, id DESC)
  WHERE NULLIF(btrim(title), '') IS NOT NULL AND NULLIF(btrim(body), '') IS NOT NULL;
