# Access matrix and network isolation

## Role-based access matrix ([policy.js](../backend/auth/policy.js))

Permissions are enforced at the gateway (`AUTH_REQUIRED=1`) and engine (`ENGINE_SHARED_SECRET`). Client-supplied role or wallet labels are ignored. A dash means deny. The [incident workspace](incident-playbook.md) requires PostgreSQL. Analysts and operators share the restricted lab queue. Auditors receive redacted copies.

| Role | Read | Trade | Case action | Admin action |
| --- | --- | --- | --- | --- |
| `prosumer` | Own node (`node:read:own`) | Own orders (`trade:own`) | Own order outcome only | — |
| `operator` | Market view | Pause or resume | Approve hold or release | — |
| `analyst` | Lab case queue | — | Investigate, correct and close | — |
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

On authentication failure the sign-in screen shows a static sample. The original dashboard mounts only after the gateway explicitly reports that authentication is disabled. The gateway never falls back to unrestricted commands.

## Protected lab settings

Use one loopback gateway with a dedicated PostgreSQL database and engine journal. Set AUTH_REQUIRED=1 on both processes and share a random service key of at least 32 characters. Use ALLOWED_ORIGINS for exact browser origins, including the port. The launcher shares these settings. The default session lifetime is 15 minutes. SESSION_TTL_MS may shorten it for tests. Use a private local environment for LAB_USERS_JSON, an array of records with unique userId and username, a disposable password of at least eight characters, a role from the table, and integer nodeId 0–14 for each prosumer. Never save credentials in source or browser storage.

The gateway checks scrypt password hashes, seals a session ID with iron-session and keeps a revocable server record. Restarting the gateway invalidates the sessions. The browser keeps bearer and CSRF values in memory, submits the CSRF header on writes, and sends the bearer in the Socket.IO handshake. Socket connections require a trusted Origin. A timer closes idle sessions. Revocation disconnects every socket for that session. Each command checks the active record again. External access would also need network isolation and a trusted TLS terminator. The local Chrome exercise uses loopback HTTP.

| Role | Implemented controls and data |
| --- | --- |
| Prosumer | One live node, quotes, own simulated sales or purchases by API, own receipt lookup, own settlement notifications. The protected browser offers a fixed 100 Wh sale. |
| Operator | Pool metrics and current surveillance evidence, including implicated orders, deliveries, device status and simulated conditions. Restrict a wallet, pause the market, review and resume. Physical simulation continues. |
| Administrator | Register the next meter version, revoke meters or sessions, read identity activity. |
| Auditor | Aggregate tick history, redacted events, replay, CSV and JSON. No wallets, raw nodes, command IDs or identified order actors. |
| Lab runner | Synthetic simulation frames, policy endpoints and authorized chaos controls including reset. |
| Analyst | Review a signed capacity alert and add evidence. Release attempts return 403 and appear in the identity log. |

The gateway limits ordinary protected requests to 120 per minute per address and socket commands to 12 per minute per session. Socket messages have a 16 KiB ceiling. The signer and verifier use compact ordered JSON and binary64 numbers with JavaScript notation thresholds. The Python tests include 0.00001, 0.000001 and 0.0000001 kW. Enrollment starts at version 1. Rotation advances exactly one version on the same household. Revoked versions stay revoked. The database locks device state before checking freshness and accepting a reading. The protected ingestion route requires the active simulation run.
