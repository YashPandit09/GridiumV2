-- A lab has one active writer. Switching journals requires an explicit, offline run rollover.
CREATE TABLE IF NOT EXISTS engine_cursor (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    run_id TEXT NOT NULL REFERENCES runs(run_id),
    seq BIGINT NOT NULL DEFAULT 0 CHECK (seq >= 0)
);
CREATE TABLE IF NOT EXISTS trade_intents (
    run_id TEXT NOT NULL REFERENCES runs(run_id),
    command_id TEXT NOT NULL,
    actor TEXT NOT NULL,
    request JSONB NOT NULL,
    receipt JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, command_id)
);
CREATE INDEX IF NOT EXISTS unresolved_orders ON orders(run_id) WHERE status IN ('unknown','hold','accepted');
CREATE INDEX IF NOT EXISTS pending_intents ON trade_intents(run_id) WHERE receipt IS NULL;
