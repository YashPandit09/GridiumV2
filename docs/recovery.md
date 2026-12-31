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
- Development retention helper `store.pruneOlderThan(cutoffIso)` purges aged non-held test rows while preserving `hold` and `unknown` records pending reconciliation.
- Redis is intentionally **deferred** until measured throughput justifies adding a separate cache/queue tier.
