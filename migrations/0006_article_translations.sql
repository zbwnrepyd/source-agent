CREATE TABLE IF NOT EXISTS article_translations (
  content_key text PRIMARY KEY,
  title text,
  body text,
  retry_at timestamptz
);

CREATE OR REPLACE FUNCTION article_translation_key(title text, body text) RETURNS text
LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
AS $$
  SELECT encode(sha256(convert_to(octet_length(title)::text || ':' || title || body, 'UTF8')), 'hex')
$$;
