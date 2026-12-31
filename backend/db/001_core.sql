-- Phase 6 core PostgreSQL schema (migration 001_core.sql).
-- All timestamps are UTC (TIMESTAMPTZ). Energy is integer Wh, stable is integer micro-USDC, fees are bps.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     TEXT PRIMARY KEY,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runs (
    run_id       TEXT PRIMARY KEY CHECK (run_id ~ '^[A-Za-z0-9_-]{1,80}$'),
    seed         INTEGER,
    revision     TEXT NOT NULL DEFAULT 'unknown',
    mode         TEXT NOT NULL DEFAULT 'simulated',
    next_seq     BIGINT NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
    started_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at     TIMESTAMPTZ
);

-- Historical events and readings keep the exact registration_version used at ingestion time.
CREATE TABLE IF NOT EXISTS devices (
    device_id             TEXT NOT NULL CHECK (device_id ~ '^[A-Za-z0-9_:-]{1,80}$'),
    registration_version  INTEGER NOT NULL CHECK (registration_version >= 1),
    node_id               INTEGER NOT NULL CHECK (node_id BETWEEN 0 AND 14),
    public_key_pem        TEXT NOT NULL,
    status                TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
    enrolled_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at            TIMESTAMPTZ,
    PRIMARY KEY (device_id, registration_version)
);

CREATE TABLE IF NOT EXISTS ticks (
    run_id          TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    episode         INTEGER NOT NULL CHECK (episode >= 1),
    episode_step    INTEGER NOT NULL CHECK (episode_step BETWEEN 1 AND 48),
    step            INTEGER NOT NULL CHECK (step >= 1),
    event_id        TEXT NOT NULL UNIQUE,
    sim_time        TIMESTAMPTZ NOT NULL,
    observed_at     TIMESTAMPTZ NOT NULL,
    received_at     TIMESTAMPTZ NOT NULL,
    source          TEXT NOT NULL,
    energy_wh       BIGINT NOT NULL CHECK (energy_wh >= 0),
    stable_minor    BIGINT NOT NULL CHECK (stable_minor >= 0),
    fee_bps         INTEGER NOT NULL CHECK (fee_bps BETWEEN 10 AND 500),
    payload         JSONB NOT NULL,
    PRIMARY KEY (run_id, step)
);

-- Raw device readings are stored separately from operational logs.
CREATE TABLE IF NOT EXISTS readings (
    id                    BIGSERIAL PRIMARY KEY,
    run_id                TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    device_id             TEXT NOT NULL,
    registration_version  INTEGER NOT NULL,
    node_id               INTEGER NOT NULL CHECK (node_id BETWEEN 0 AND 14),
    sequence              BIGINT NOT NULL CHECK (sequence >= 1),
    observed_at           TIMESTAMPTZ NOT NULL,
    received_at           TIMESTAMPTZ NOT NULL,
    generation_kw         DOUBLE PRECISION NOT NULL CHECK (generation_kw >= 0),
    load_kw               DOUBLE PRECISION NOT NULL CHECK (load_kw >= 0),
    soc_pct               DOUBLE PRECISION NOT NULL CHECK (soc_pct BETWEEN 0 AND 100),
    payload_sha256        TEXT NOT NULL,
    signature_b64         TEXT NOT NULL,
    status                TEXT NOT NULL CHECK (status IN ('accepted', 'rejected')),
    reason                TEXT,
    UNIQUE (run_id, device_id, sequence),
    FOREIGN KEY (device_id, registration_version)
        REFERENCES devices(device_id, registration_version)
);

CREATE TABLE IF NOT EXISTS orders (
    run_id          TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    command_id      TEXT NOT NULL CHECK (command_id ~ '^[A-Za-z0-9_-]{1,80}$'),
    terms_digest    TEXT NOT NULL,
    side            TEXT NOT NULL CHECK (side IN ('stable_to_energy', 'energy_to_stable')),
    amount_in       BIGINT NOT NULL CHECK (amount_in > 0),
    min_amount_out  BIGINT NOT NULL CHECK (min_amount_out >= 0),
    fee_bps         INTEGER NOT NULL CHECK (fee_bps BETWEEN 10 AND 500),
    step            INTEGER NOT NULL CHECK (step >= 0),
    node_id         INTEGER CHECK (node_id IS NULL OR node_id BETWEEN 0 AND 15),
    quote_id        TEXT,
    actor           TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('quoted', 'accepted', 'filled', 'rejected', 'expired', 'unknown', 'hold')),
    reason          TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (run_id, command_id)
);

CREATE TABLE IF NOT EXISTS fills (
    delivery_id       TEXT PRIMARY KEY,
    run_id            TEXT NOT NULL,
    command_id        TEXT NOT NULL,
    amount_in         BIGINT NOT NULL CHECK (amount_in > 0),
    amount_out        BIGINT NOT NULL CHECK (amount_out > 0),
    fee_amount        BIGINT NOT NULL CHECK (fee_amount >= 0),
    new_energy_wh     BIGINT NOT NULL CHECK (new_energy_wh >= 0),
    new_stable_minor  BIGINT NOT NULL CHECK (new_stable_minor >= 0),
    filled_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, command_id),
    FOREIGN KEY (run_id, command_id)
        REFERENCES orders(run_id, command_id) ON DELETE CASCADE
);

-- Operational events (no raw private readings).
CREATE TABLE IF NOT EXISTS events (
    event_id        TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    sequence        BIGINT NOT NULL CHECK (sequence >= 1),
    step            INTEGER NOT NULL CHECK (step >= 0),
    observed_at     TIMESTAMPTZ NOT NULL,
    received_at     TIMESTAMPTZ NOT NULL,
    actor           TEXT NOT NULL,
    source          TEXT NOT NULL CHECK (source IN ('engine', 'gateway', 'market', 'device', 'operator', 'replay', 'system')),
    correlation_id  TEXT NOT NULL,
    type            TEXT NOT NULL,
    outcome         TEXT NOT NULL CHECK (outcome IN ('accepted', 'filled', 'rejected', 'expired', 'unknown', 'denied', 'hold', 'recorded', 'cleared', 'injected')),
    reason          TEXT,
    schema_version  INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (run_id, sequence)
);

CREATE TABLE IF NOT EXISTS outbox (
    outbox_id   BIGSERIAL PRIMARY KEY,
    event_id    TEXT NOT NULL UNIQUE REFERENCES events(event_id) ON DELETE CASCADE,
    run_id      TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
    topic       TEXT NOT NULL,
    payload     JSONB NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sent_at     TIMESTAMPTZ,
    attempts    INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0)
);

-- Indexes required by history queries, replay and outbox draining.
CREATE INDEX IF NOT EXISTS idx_ticks_run_observed ON ticks (run_id, observed_at);
CREATE INDEX IF NOT EXISTS idx_readings_run_node_seq ON readings (run_id, node_id, sequence);
CREATE INDEX IF NOT EXISTS idx_orders_run_step ON orders (run_id, step);
CREATE INDEX IF NOT EXISTS idx_events_run_seq ON events (run_id, sequence);
CREATE INDEX IF NOT EXISTS idx_events_run_received ON events (run_id, received_at);
CREATE INDEX IF NOT EXISTS idx_events_type ON events (run_id, type);
CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox (outbox_id) WHERE sent_at IS NULL;
