CREATE TABLE IF NOT EXISTS incidents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 run_id text NOT NULL REFERENCES runs,
 node_id integer NOT NULL,
 device text,
 state text NOT NULL DEFAULT 'opened' CHECK(state IN ('opened','investigating','contained','recovering','closed')),
 first_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_seen timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS incident_scope ON incidents(run_id,node_id,last_seen);
CREATE TABLE IF NOT EXISTS case_history (
 seq bigserial PRIMARY KEY,
 incident uuid NOT NULL REFERENCES incidents,
 evidence uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
 source text,
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor text NOT NULL,
 action text NOT NULL,
 revision text NOT NULL,
 details jsonb NOT NULL,
 digest text NOT NULL,
 UNIQUE (incident,source)
);
CREATE INDEX IF NOT EXISTS case_sequence ON case_history(incident,seq);
CREATE TABLE IF NOT EXISTS case_access (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 incident uuid NOT NULL REFERENCES incidents,
 actor text NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 purpose text NOT NULL,
 copy jsonb
);
INSERT INTO schema_migrations(version) VALUES ('003_security') ON CONFLICT DO NOTHING;
