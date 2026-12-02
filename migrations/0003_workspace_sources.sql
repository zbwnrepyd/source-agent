ALTER TABLE sources ADD COLUMN IF NOT EXISTS last_collection jsonb;

CREATE INDEX IF NOT EXISTS sources_catalog_key_idx ON sources ((meta->>'sourceKey'));
CREATE INDEX IF NOT EXISTS items_source_published_at_idx ON items (source_id, published_at DESC)
  WHERE published_at IS NOT NULL;
