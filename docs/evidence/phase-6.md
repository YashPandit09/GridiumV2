# Phase 6 Evidence · Event storage and replay (PostgreSQL 17)

Rollback point before Phase 6: `f3d3656`.

## Summary & Worksheet D handoff

Phase 6 introduces durable **PostgreSQL 17** storage (`001_core.sql`), JSON schema validation for operational events (`schemas/event.v1.json`), transactional order/fill + event + outbox commits (`backend/db/store.js`, `backend/db/outbox.js`), portable local PostgreSQL 17 lifecycle management (`backend/db/pg_local.js`), cursor-paginated history/replay/redacted export routes (`backend/routes/history.js`), the `/replay` dashboard view (`ReplayPage.tsx`), and disposable PostgreSQL clusters in CI.

- **Decision:** Ready to advance to Phase 7.
- **Unresolved risks / next owner:** `P1-07` (auth/RBAC/device signing in Phase 7; chain P10; proofs P11), `P1-08` (Starlette httpx deprecation & Vite chunk warning, Phase 15), `P1-09` (quarantined `blockchain/package-lock.json`, review due `2027-01-30`).

## Recovery review after 6d6121b

The first review found missing household postings, a 500-row cutoff, lost engine state and a snapshot-only drill. Migration 002 and the independent receipt log address the recovery boundary. The original results below describe the earlier build.

| Worksheet D check | Repeated result |
| --- | --- |
| Recovery from post-cutoff loss | PostgreSQL 17.12 custom archive, cutoff sequence 348, backup age 2,174 ms, independent high-water 362, isolated restore through verified retry 606 ms, 48 ticks, 314 fills, zero missing, one T17 execution. An earlier trial recovered 335 through 349 in 572 ms. |
| Reconciliation | All 720 node records, 16 wallets, both final reserves and ordered event IDs matched. The test stops and restarts PostgreSQL and injects a lost engine response. The measured interval covers isolated database recovery and verification only. |
| Live services | Restarted gateway and then both processes. Same run and delivery ID, changed amount returned 409. Stopping PostgreSQL kept the gateway alive with 503 hold. Cold archive playback succeeded with the engine offline. |
| Limits | One lab writer, surviving engine journal, isolated test databases. A simultaneous loss of both stores has no demonstrated recovery guarantee. See [recovery procedure](../recovery.md). |

## Original checklist verification

| Item | Status | Evidence |
| --- | --- | --- |
| 6.1 Event record & schema (`event.v1.json`, `001_core.sql`, `store.js`) | Verified | `runs`, `devices` (versioned PK), `ticks`, `readings` (separate table, composite FK to `devices`), `orders`, `fills` (composite FK preventing cross-run refs), `events`, `outbox`; UTC `TIMESTAMPTZ` and integer `Wh`/`micro-USDC`/`bps`. |
| 6.2 Persist once & recover (`outbox.js`, `index.js`, `recovery.test.js`) | Verified | Worked check **T17**: commit fill + pending outbox row, stop store before notify, restart & drain once, retry `T17` returns original `delivery_id`, conflicting amount throws `409 Conflict`. Storage loss returns HTTP `503` `{ status: "hold" }`. |
| 6.3 History, replay & exports (`routes/history.js`, `ReplayPage.tsx`) | Verified | Keyset cursor pagination, source/type filters, replay scrubber, visible gap markers, redacted JSON/CSV exports with `schemaVersion`, `revision`, and CSV formula-injection neutralization (`'=SUM(1+1)`). |
| Companion `docs/recovery.md` & `restore.test.js` | Verified | Real **`pg_dump -Fc` → `pg_restore --exit-on-error`** drill into isolated database `gridium_restore_isolated` matched all counts and `last_sequence` in `< 1 s` (well under `15 min` RTO / `5 min` RPO targets). |

## Live bugs caught & fixed during Phase 6 verification

1. **Windows `pg_ctl start` pipe inheritance (`backend/db/pg_local.js`):** Switched `stdio: 'pipe'` to `stdio: 'ignore'` and omitted Unix-only `-k` on Windows so background `postgres.exe` does not hold Node pipe handles open.
2. **Desk swap account constraint (`backend/db/001_core.sql`):** `AmmPage.tsx` (from `cc23476`) submits UI swaps under `nodeId: 15`, violating `orders_node_id_check` (`0..14`). Widened `orders.node_id` to `0..15` while keeping household `devices`/`readings` strictly `0..14`.
3. **Duplicate `CHAOS` event when PG outbox is active (`backend/stream.js`, `backend/index.js`):** Added `emitDirect: !store` so command events emit strictly once through the transactional outbox across reconnects.

## Verification across Phases 1–6

- Portable PostgreSQL 17.12 binaries downloaded from EnterpriseDB and **SHA-256 verified** (`a8cc32b7b87f849fe02f53a07a08f5f3fea1941bd607d347f1454e0502806a08`) to `%LOCALAPPDATA%\Gridium\pgsql`.
- `python -m pip check`: No broken requirements found.
- `npm audit --prefix backend --audit-level=high` (including `pg`): `0` vulnerabilities.
- `npm audit --prefix frontend --audit-level=high`: `0` vulnerabilities.
- `node frontend/scripts/check-gateway.mjs`: passed (`0` errors).
- `tsc --noEmit` (app & node), `eslint --max-warnings=0`, `vite build`: passed.
- `ruff check --select E9,F`: All checks passed.
- `pytest -qs ai-engine/tests`: **`106 passed, 1 warning`**.
- `node --test backend/test/gateway.test.cjs backend/tests/stream.test.js backend/tests/recovery.test.js backend/tests/restore.test.js`: **`18 passed, 0 failed`** against real PostgreSQL 17.12.
- `PORT=18000 pytest -qs tests`: **`7 passed`**.
- Live full-stack E2E with `DATABASE_URL` + `REQUIRE_STORAGE=1`: `check-ui.mjs` + `check-stream.mjs --day` (48 consecutive ticks through step `137`, swap recovery across reload, single reset event across reconnect) passed. Reconciled PG counts: `{"runs": 1, "ticks": 137, "events": 142, "orders": 2, "fills": 2, "outbox_total": 142, "outbox_pending": 0, "last_sequence": 142}`.

## Screenshot

- [Run Replay & History (live PostgreSQL 17)](phase-6/replay.png)
