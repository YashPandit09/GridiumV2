# Phase 7 Access Matrix & Network Isolation

## Role-based access matrix ([policy.js](../backend/auth/policy.js))

Permissions are enforced at the gateway (`AUTH_REQUIRED=1`) and engine (`ENGINE_SHARED_SECRET`). Client-supplied role or wallet labels are ignored. A dash (`—`) means **deny by default** and logs a redacted `ACCESS_DENIED` event.

| Role | Read | Trade | Case action | Admin action |
| --- | --- | --- | --- | --- |
| `prosumer` | Own node (`node:read:own`) | Own orders (`trade:own`) | View own status | — |
| `operator` | Market view | Pause or resume | Approve hold or release | — |
| `analyst` | Scoped case | — | Investigate and propose | — |
| `admin` | Identity logs | — | — | Enroll/revoke devices & revoke sessions |
| `auditor` | Redacted history (`history:read`, `history:export`) | — | Read only | — |
| `lab_runner` | Test run | — | — | Test fixtures only (`chaos:inject`, `chaos:reset`) |

## Network isolation

```mermaid
flowchart LR
    Browser["Browser"] -->|"HTTPS/WSS · Origin + CSRF + Session"| Gateway["Gateway (8000)"]
    Gateway -->|"X-Gridium-Service-Key (ENGINE_SHARED_SECRET)"| Engine["FastAPI Engine (8001)"]
    Gateway -->|"DATABASE_URL (private network)"| PG["PostgreSQL 17"]
    Meter["Simulated Meter (device_client.py)"] -->|"Ed25519 signed reading"| Gateway
```

- **External boundary:** Hosted profiles expose only the gateway over HTTPS/WSS with trusted `ALLOWED_ORIGINS` and CSRF token checks on browser writes. Revoked sessions receive `auth_revoked` and are disconnected immediately.
- **Internal services:** Direct unauthenticated requests to the engine return HTTP `401` when `ENGINE_SHARED_SECRET` is configured. Browsers never receive `DATABASE_URL`, `ENGINE_SHARED_SECRET`, or raw device private keys.
- **Local exception:** When `AUTH_REQUIRED` and `ENGINE_SHARED_SECRET` are unset in single-machine loopback development (`127.0.0.1`), legacy dev tests continue using disposable synthetic data. Never publish or fund wallets in that profile.

## Device identity & key separation

- [device_client.py](../ai-engine/device_client.py) generates disposable local Ed25519 keypairs via `cryptography`. Only the public key PEM is registered in PostgreSQL `devices(device_id, registration_version)`.
- [devices.js](../backend/auth/devices.js) rejects private keys at enrollment, checks `reading.v1.json`, binds readings to `(deviceId, registrationVersion, nodeId, runId, sequence, observedAt, units, values)`, rejects stale/future readings (`maxAgeMs = 30s`), revokes old versions without deleting historical rows, and enforces `UNIQUE (run_id, device_id, sequence)` atomically.

## Fallback

On authentication failure, restricted routes return `401`/`403` and the UI remains restricted to offline `Mock`/`Replay` sample views. The gateway never falls back to unrestricted commands.
