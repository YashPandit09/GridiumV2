# Gridium trust boundaries and STRIDE register

Current lab flow: browser ↔ Vite / gateway (Socket.IO) ↔ FastAPI loop. The browser can also reach local chain tooling separately. The default loopback demo is open. The [protected profile](access-matrix.md) checks sessions, filters outbound data and authenticates the engine on HTTP and WebSocket connections. Use only synthetic data on a trusted local machine, keep wallets disconnected and avoid untrusted sites during testing. No public deployment.

## Current local boundaries

```mermaid
flowchart LR
    subgraph Client["Browser"]
        UI["Dashboard"]
        Mock["Fallback data"] --> UI
    end
    subgraph Lab["Local services"]
        V["Vite 5173"] -->|assets| UI
        UI <-->|"HTTP and Socket.IO"| G["Gateway 8000"]
        G <-->|"Local HTTP, direct"| E["FastAPI 8001"]
        E <--> S["Simulation + private receipt journal"]
        G <-->|"Durable intents, history, outbox"| DB["PostgreSQL"]
        G --> A["Role projections and session revocation"]
        G -.->|optional proving| P["Circuit files"]
    end
    UI -.->|optional wallet RPC| H["Local chain and mock verifier"]
```

The open demo provides no user identity check. A gateway health response alone cannot establish that the simulation advances. The proof path and local chain are outside Phase 1 verification.

## Target flows

The following controls are planned. The dashed evaluation route keeps ground truth separate from policy observations.

```mermaid
flowchart TB
    subgraph Inputs["A · Devices"]
        M["Meter"] -->|signed reading| I["Ingestion checks"]
        I -->|accepted observations| E["Engine"]
        I -->|rejection| Log["Event store"]
        M -.->|ground truth only| Eval["Evaluator"]
    end
    subgraph Access["B · Operator access"]
        B["Browser"] -->|identity and command| G["Gateway authorization"]
        G -->|approved command| E
        E --> Log
        Log -->|role-filtered updates| B
    end
    subgraph Settlement["C · Settlement and evidence"]
        G -->|authorized order| L["Ledger or local contract"]
        B -->|public statement and proof| V["Verification"]
        V --> L
        L -->|confirmed result| R["Reconciliation"]
        R --> Case["Analyst case"]
    end
```

- **A. Device → ingestion.** Simulated meter → signed reading → gateway validation → accepted record or rejection. Ground truth travels separately to evaluation. Only contemporaneous observations reach the controller.
- **B. Browser → services.** Browser → authenticated gateway → authorized command → internal engine → event store → filtered browser update. Bind identity server-side. Check order freshness before balance changes.
- **C. Settlement → evidence.** Authorized order → simulation ledger or local contract → confirmed result → reconciled projection → analyst case. In device mode private proof inputs stay in the browser. Only the approved public statement and proof reach verification. Today the optional proof route accepts raw inputs and the verifier is a mock.

## Design risks

Ratings are qualitative estimates before controls. The project maintainer owns all rows through the indicated subsystem. The test IDs are planned acceptance criteria, not completed controls.

|Risk and service|Likelihood / impact|Owner and mitigation|Test ID and expected evidence|Residual exposure|
|---|---|---|---|---|
|Spoofed meter, ingestion|High / high, false identity|Gateway P7 (**implemented** in `devices.js` + `device_client.py` + `reading.v1.json`), enroll & verify Ed25519 devices|S01 unknown/revoked meter rejected (`access.test.js`, `test_device_client.py`)|Stolen device key|
|Tampered reading or report, ingestion and exports|High / high, lost evidence|Evidence P7/11 (P7 Ed25519 signature + redacted CSV/JSON exports complete; P11 proofs pending)|T01 modified reading rejected (`invalid_signature`), CSV formula neutralized|Compromised producer|
|Repudiated release, case store|Medium / high, missing accountability|Operations P8 records actor, action, UTC time, reason and evidence|R01 [reconstruct a release](evidence/phase-8.md) and verify refused attempts|Shared accounts and privileged DB edits|
|Private load disclosure, browser and proof API|High / high, privacy loss|Privacy P7/11 (P7 cross-node RBAC + operational log redaction complete; P11 proofs pending)|I01 cross-node read `403`, raw `loadKW`/`generationKW` omitted from `events`|Aggregate inference|
|Slow consumer, stream|Medium / high, stale decisions|Engine P2/14 (P2 cursor/gaps/freshness complete; P14 load pending)|D01 stall then reconnect and reconcile|Resource saturation|
|Privilege escalation, commands and ledger|High / critical, unauthorized settlement|Access P7/13 (P7 `policy.js`, `session.js`, `AUTH_REQUIRED=1`, `ENGINE_SHARED_SECRET` complete)|E01 ordinary user denied chaos/admin/other-node actions, denial audited (`access.test.js`, `roles.test.js`)|Privileged account misuse|

Unauthorized settlement, lost evidence and disclosure of private data block release. Revisit at Phases 4, 7, 10, 11 and 15 and whenever a boundary changes. Keep keys, raw observations and tokens out of CI artifacts.
