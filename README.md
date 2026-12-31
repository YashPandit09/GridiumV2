# Gridium V2

Gridium is an experimental local energy-market simulator. A Python FastAPI process runs a 15-household environment and a PyTorch DDPG actor. A Node gateway forwards snapshots over Socket.IO to a React, TypeScript and Three.js dashboard. Solidity and Circom experiments live in a separate directory.

**Phase 7 adds NIST zero-trust RBAC (`backend/auth/policy.js`), short-lived sessions with revocation/CSRF/Origin checks (`AUTH_REQUIRED=1`), engine isolation (`ENGINE_SHARED_SECRET`), and Ed25519 simulated meter enrollment/signing (`device_client.py`, `devices.js`).** Built on Phase 6's PostgreSQL 17 event store and `/replay` UI. Use synthetic data, keep wallets disconnected and stay on a trusted machine; on-chain settlement (Phase 10) and ZK proof verification (Phase 11) remain pending. See [known issues](docs/checks.md) and the [access matrix](docs/access-matrix.md).

## Local simulation controls

Manual swaps use the dedicated funded demo wallet and a binding server quote. If a reply is lost, check the original order in the same browser tab. [Market rules](docs/market-rules.md) describe the in-memory limits.

Training produces a candidate. Follow the [approval and rollback procedure](docs/model-card.md) to run a reviewed actor. With no approval the demo charges 134 bps. The dashboard compares a frozen [432-step evaluation](fixtures/policy-comparison.json) separately from the current live decision. New evaluations default to `reports/policy-comparison.json`.

## Install once in a clean checkout

Tested with Python 3.12, Node 22.14.0 and npm. Use PowerShell 7 (`pwsh`) or Windows PowerShell 5.1. Tests fall back to `powershell.exe` on Windows when `pwsh` is absent. The CPU wheel instructions target Windows or Linux x64. The original broad requirements files are for other workflows. Use the Phase 1 pins here.

```sh
git clone https://github.com/YashPandit09/GridiumV2.git
cd GridiumV2
python -m venv .venv
```

Activate with `.\.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` in Bash, then run from the root.

```sh
python -m pip install --only-binary=:all: --require-hashes -r requirements-lab.txt
python -m pip check
npm ci --prefix backend
npm ci --prefix frontend
```

No dataset, trained weights, chain node, proof artifacts, API key or root npm install is required. Without weights, the engine starts with an untrained actor. Only load trusted model files.

## Start and stop

```sh
python app.py
```

Wait for all three READY messages. Open [the local dashboard](http://127.0.0.1:5173). Ctrl+C stops the owned children. The launcher does no installs or builds and refuses occupied ports. For a single readiness cycle use `python app.py --smoke-test`.

|Service|Default|Port variable|
|---|---|---|
|FastAPI|127.0.0.1:8001|AI_PORT|
|Socket.IO gateway|127.0.0.1:8000|PORT|
|Vite|127.0.0.1:5173|FRONTEND_PORT|

If 8000 is busy, use `$env:PORT = '18000'` in PowerShell or `export PORT=18000` in Bash before launching. The launcher passes the URLs to the gateway and Vite. The gateway connects directly to loopback engines even with HTTP proxy variables set. Remote engine URLs retain normal proxy handling. Leave other services running. Unset the override to return to the defaults.

To test a prebuilt UI locally, run these separately.

```sh
npm run build --prefix frontend
python app.py --prod
```

Open the gateway URL in this mode. Vite stays off. The existing RENDER and IS_RENDER environment flags imply static mode and a network-facing gateway, so leave them unset locally. No public deployment is included.

## Verify

After the static build, stop the launcher and run `npm test` from the root in the activated Python environment. This exercises the engine, gateway and startup suite, including intentional failures and automatic cleanup. See [checks and results](docs/checks.md) for individual commands, static analysis and CI. Tests assume a clean lab without local proving artifacts.

Run `python scripts/check_browser.py` after the build to check the dashboard, 48 consecutive live steps and a command retry across a reconnect. This starts and stops its own lab on ports 18100 and 18101 by default. Set `PORT` and `AI_PORT` to override. Install Chrome or Edge, or set `CHROME_PATH` to a local Chromium executable.

For an already running, disposable development session, run `pwsh -NoProfile -File scripts/e2e-flight-check.ps1`. On Windows PowerShell 5.1, substitute `powershell.exe` for `pwsh`. This injects a simulated cloud event. Pass `-Gateway http://127.0.0.1:18000` if using the example override, and use `-Engine` for a custom engine URL. Only the explicit missing-artifact response skips optional proving. Use `-RequireProof` to make it mandatory.

## Manual recovery

From the root, in three separate terminals with default ports free, run one command per terminal. Activate the virtual environment for Python.

```sh
python -m uvicorn main:app --app-dir ai-engine --host 127.0.0.1 --port 8001
node backend/index.js
npm run dev --prefix frontend -- --host 127.0.0.1 --port 5173 --strictPort
```

Windows users may also run `ai-engine\start.bat` for the first command. Stop each terminal with Ctrl+C. If configuring these commands individually, pass AI_ENGINE_URL to Node and VITE_SOCKET_URL and VITE_GATEWAY_URL to the frontend. Avoid build-time URL overrides for the same-origin static UI.

## Project records

- [Source manifest](docs/baseline.md) and [integration decision](docs/decisions/001-baseline.md)
- [Threat model and release blockers](docs/threat-model.md)
- [Worksheet D and test record](docs/evidence/phase-1.md)
- [Phase 2 telemetry and browser evidence](docs/evidence/phase-2.md)
- [Phase 3 energy report](docs/evidence/phase-3.md), [energy model](docs/energy-model.md) and [data provenance](docs/data.md)
- [Phase 2 and 3 review](docs/evidence/review-2-3.md) and [verification commands](docs/checks.md)
- [Continuous integration](.github/workflows/ci.yml)

Original Live-Ai team — Shaunak Rane, Yash Pandit and Sanket Deka. The imported code retains historical AegisGrid names.
