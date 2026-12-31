# Phase 7 Evidence · User access and device identity

Rollback point before Phase 7: `26af515` (Phase 6 complete and pushed).

## Summary & Worksheet D handoff

Phase 7 enforces NIST zero-trust RBAC across all 6 roles (`prosumer`, `operator`, `analyst`, `admin`, `auditor`, `lab_runner`), short-lived server-side sessions with `scrypt` password hashing, CSRF/Origin validation, live Socket.IO session revocation and disconnection, private engine authentication (`ENGINE_SHARED_SECRET`), redacted `ACCESS_DENIED` audit logging in PostgreSQL, and disposable **Ed25519** simulated meter identity (`cryptography==51.0.1` + Node `node:crypto`).

- **Decision:** Ready to advance to Phase 8 (stopped after Phase 7).
- **Unresolved risks / next owner:** `P1-07` (auth/RBAC/device identity resolved in Phase 7; chain P10 and ZK proofs P11 remain), `P1-08` (Starlette httpx deprecation & Vite chunk warning, Phase 15), `P1-09` (quarantined `blockchain/package-lock.json`, review due `2027-01-30`).

## Checklist verification

| Item | Status | Evidence |
| --- | --- | --- |
| 7.1 Roles & trust boundaries (`policy.js`, `roles.test.js`, `threat-model.md`) | Verified | All 6 roles tested for allowed and forbidden actions, cross-node prosumer isolation (`403`), and default deny for unknown/null/spoofed subjects. |
| 7.2 Protect every entry point (`session.js`, `index.js`, `main.py`) | Verified | `AUTH_REQUIRED=1` enforces short-lived sessions, CSRF/Origin validation (`403`), rate limiting (`429`), Socket.IO auth handshake + per-message auth + immediate `auth_revoked` disconnect. `ENGINE_SHARED_SECRET` rejects direct unauthenticated engine calls (`401`). |
| 7.3 Enrolled simulated meters (`device_client.py`, `devices.js`, `reading.v1.json`) | Verified | Cross-language Ed25519 signing verified (`test_device_client.py` + `access.test.js`): rejects private key enrollment, unknown/revoked devices, tampered payloads (`401`), stale/future timestamps (`422`), and duplicate sequences (`409`). Rotation preserves prior version rows. |
| Companion `docs/access-matrix.md` & `access.test.js` | Verified | Worked check enrolls `home0` (node `0`) and `home1` (node `1`), revokes `home0` while its socket is open (`auth_revoked` + `401`), confirms `home1` stays live, checks redacted `ACCESS_DENIED` audit logs, and verifies Node TLS rejects self-signed certificates by default. |

## Verification across Phases 1–7

- `python -m pip check`: No broken requirements found (added hash-pinned `cryptography==51.0.1`, `cffi==2.1.1`, `pycparser==3.12` to `requirements-lab.txt`).
- `npm audit --prefix backend --audit-level=high`: `0` vulnerabilities.
- `npm audit --prefix frontend --audit-level=high`: `0` vulnerabilities.
- `node frontend/scripts/check-gateway.mjs`: passed (`0` errors).
- `tsc --noEmit` (app & node), `eslint --max-warnings=0`, `vite build`: passed.
- `ruff check --select E9,F`: All checks passed.
- `pytest -qs ai-engine/tests`: **`107 passed, 1 warning`** (including cross-language Python `DeviceClient` → Node `devices.js` Ed25519 test).
- `node --test backend/test/gateway.test.cjs backend/tests/stream.test.js backend/tests/recovery.test.js backend/tests/restore.test.js backend/tests/roles.test.js backend/tests/access.test.js`: **`23 passed, 0 failed`** against real portable PostgreSQL 17.12, live `AUTH_REQUIRED=1` gateway, and `ENGINE_SHARED_SECRET`-protected engine.
- `PORT=18000 pytest -qs tests`: **`7 passed`**.
