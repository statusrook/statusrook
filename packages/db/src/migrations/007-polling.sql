-- Only expose the scheduling floor, never the app schema or its other settings.
CREATE VIEW ingest.policy AS SELECT interval_floor_s FROM app.settings;
GRANT SELECT ON ingest.policy TO statusrook_collector;

ALTER TABLE catalog.source
  ADD COLUMN retired_at timestamptz,
  ADD COLUMN mapping_hash text;
ALTER TABLE ingest.poll
  ADD COLUMN baseline_hash text,
  ADD COLUMN denied integer NOT NULL DEFAULT 0,
  ADD COLUMN quarantined boolean NOT NULL DEFAULT false,
  ADD COLUMN suspended boolean NOT NULL DEFAULT false;
