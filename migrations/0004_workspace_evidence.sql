CREATE TABLE IF NOT EXISTS workspace_evidence (
  id         text PRIMARY KEY,
  item_id    text NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
  topic      text NOT NULL,
  role       text NOT NULL CHECK (role IN ('firsthand', 'record', 'analysis')),
  speaker    text NOT NULL DEFAULT '',
  locator    text NOT NULL DEFAULT '',
  excerpt    text NOT NULL,
  claim      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS workspace_evidence_item_idx ON workspace_evidence (item_id);

CREATE TABLE IF NOT EXISTS workspace_decisions (
  id         text PRIMARY KEY,
  title      text NOT NULL,
  person     text NOT NULL DEFAULT '',
  company    text NOT NULL DEFAULT '',
  decided_at date,
  situation  text NOT NULL DEFAULT '',
  choice     text NOT NULL,
  outcome    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace_decision_evidence (
  decision_id text NOT NULL REFERENCES workspace_decisions(id) ON DELETE CASCADE,
  evidence_id text NOT NULL REFERENCES workspace_evidence(id) ON DELETE RESTRICT,
  position    integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (decision_id, evidence_id),
  UNIQUE (decision_id, position)
);

CREATE INDEX IF NOT EXISTS workspace_decision_evidence_note_idx ON workspace_decision_evidence (evidence_id);
