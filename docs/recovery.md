# Phase 6 Recovery, Schema & Retention Guide (PostgreSQL 17)

## Logical schema & invariants ([001_core.sql](../backend/db/001_core.sql))

- All timestamps are UTC (`TIMESTAMPTZ`). Energy uses integer `Wh`, stable currency uses integer `micro-USDC`, and fees use integer basis points (`[10, 500]`).
- `runs`: parent row (`run_id`, `seed`, `revision`, `mode`, `next_seq` monotonic sequence lock).
- `devices`: `(device_id, registration_version)` primary key so historical readings and events preserve the exact enrollment version used at ingestion time.
- `ticks`: `PRIMARY KEY (run_id, step)` and `UNIQUE (event_id)`.
- `readings`: separated from operational logs; `UNIQUE (run_id, device_id, sequence)` and composite FK to `devices(device_id, registration_version)`.
- `orders` & `fills`: `PRIMARY KEY (run_id, command_id)` and composite FK preventing cross-run references; `terms_digest` enforces HTTP `409 Conflict` when reusing a command ID with different terms.
- `events` & `outbox`: committed atomically in the same transaction; `outbox` drains at-least-once notifications safely across restarts using `FOR UPDATE SKIP LOCKED` and stable `eventId`.

## Recovery objectives & backup drill (NIST CP)

- **Proposed lab targets:** RTO ≤ `15 min`, RPO ≤ `5 min`.
- **Snapshot method:** PostgreSQL custom-format archive (`pg_dump -Fc`), restored into an isolated database with `pg_restore --no-owner --no-acl --exit-on-error`.
- **Verification procedure** (automated in [restore.test.js](../backend/tests/restore.test.js)):
  1. Take `pg_dump -Fc` snapshot of the source database.
  2. Create an isolated target database and run `pg_restore`.
  3. Compare `runs`, `ticks`, `events`, `orders`, `fills`, `outbox_total`, `outbox_pending`, and `last_sequence` against source reconciliation counts.
  4. Require zero duplicate postings and zero unexplained missing confirmed settlements before resuming writes.
- **Storage outage fallback:** While PostgreSQL is unreachable (or `REQUIRE_STORAGE=1` without `DATABASE_URL`), `POST /execute-trade` returns HTTP `503` `{ status: "hold" }`, leaving balances untouched.
- **Rollback snapshot:** Never apply destructive schema changes without first running a test restore against a disposable database.

## Retention, redaction & OWASP logging

- Operational event payloads run through `redactPayload()` (strips keys matching `secret|token|password|private|key|signature|authorization|cookie|pem`, summarizes `nodes` as `nodeCount` instead of raw household readings).
- Redacted JSON and CSV exports include `schemaVersion`, `revision`, and `exportedAt`; CSV cells beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` are prefixed with `'` to neutralize formula injection.
- Development retention helper `store.pruneOlderThan(cutoffIso)` purges only delivered tick history. Retain at least seven days in development. Use an offline, backed-up test database. Keep unresolved runs, operational evidence and settlement receipts. Never purge an active journal.
- Redis is intentionally **deferred** until measured throughput justifies adding a separate cache/queue tier.

## Migration 002 and the restart boundary

Run one gateway and one engine per database. Set DATABASE_URL for both, REQUIRE_STORAGE=1, GRIDIUM_REVISION to the reviewed commit and GRIDIUM_JOURNAL to a persistent private file outside the public tree. Standalone main.py defaults to reports/engine-PORT.sqlite. The local SQLite file holds a full-synchronous checkpoint and append-only recovery receipts. PostgreSQL owns the query, notification, command intent and audit tables. Keep these on independent durable storage. The unconfigured app.py demo remains ephemeral.

1. Stop external writes. Preserve the old database, journal and revision. Before a migration, restore a custom-format backup into an empty isolated database and verify it. Never run a destructive restore over the source.
2. Restore with pg_restore --exit-on-error --no-owner --no-acl into the isolated target. Record the backup time, engine_cursor, per-run maximum sequence, counts and delivery IDs independently. Copy the journal only with its writer stopped. Keep credentials, backups and raw receipts outside Git.
3. Start the matching engine and gateway privately. The gateway compares run and cursor, replays contiguous receipt pages, and advances its cursor in the transaction that writes postings and notifications. A pending intent with no engine receipt is closed as rejected on the writer. It is never resubmitted. Repeating the original command returns its stored outcome.
4. Compare counts, ordered IDs, gaps, wallets, reserves, pending intents, active incident holds, `case_history`, and rejected `trade_intents` against the independent record before admitting traffic. Because holds and hold-rejection receipts live in PostgreSQL rather than the engine journal, `sync()` can succeed against an outdated pre-hold backup even when a subsequent hold and rejected trade are missing. Stop for missing evidence, an unknown order, a missing hold, a changed run or a regressed cursor. Restore the matching pair before retrying. A planned run change uses a new database and journal after the prior run is archived.
5. Run node --test backend/tests/cutover.test.js and retain its diagnostic. It uses a real PostgreSQL outage and restore with a Python-generated day and a simulated transport timeout. The 15-minute and five-minute objectives apply to this lab scenario. Other streams such as administrative changes and meter records require their own current backup or WAL archive. Do not reopen a restored protected lab until those records have also been verified.
