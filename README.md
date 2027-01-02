# Gridium V2

Gridium is a local simulator for a 15-household energy market. A FastAPI engine handles half-hour grid physics, an integer AMM, and a DDPG fee controller. A Node.js gateway validates snapshots, checks access, writes events to PostgreSQL, and pushes live updates over Socket.IO to a React and Three.js dashboard. The optional [local settlement drill](docs/contracts.md) uses Hardhat chain 31337 and disposable test accounts.

![Gridium V2 architecture and trust boundaries](docs/assets/architecture.svg)

Gridium uses synthetic readings and simulated balances. You can run the dashboard on loopback without a database, or enable PostgreSQL and sign in as one of six roles. In the protected lab, a household sees its own readings and can trade from its own account. An auditor can replay a day without seeing individual meter readings.

In the protected lab, open `/soc` as an analyst, operator or auditor to review incidents. See the [incident playbook](docs/incident-playbook.md), [detection rules](docs/detections.md) and [Phase 8 drill](docs/evidence/phase-8.md). Sign in as a lab runner to compare recorded rule decisions, advisory scores and settlement outcomes from the [Phase 9 detection study](experiments/detection.md).

The auditor workspace and AMM Execute tab display confirmed local receipts. For a proof-enabled development pool, follow the [surplus proof and case integrity drill](docs/proof-scope.md). See the [known issues](docs/checks.md) and [access matrix](docs/access-matrix.md).

## How the local controls behave

The local demo uses a separate funded wallet (`nodeId: 15`). Protected accounts use the node assigned at sign-in. Each quote depends on the current reserves. If the response drops, check the original order before submitting another. The [market rules](docs/market-rules.md) explain rounding and settlement.

Training creates a candidate checkpoint rather than pushing directly to live serving. Follow [model-card.md](docs/model-card.md) to approve or roll back a model bundle. Without an approved manifest, the engine explicitly falls back to a fixed **134 bps** fee. On `/intelligence`, the frozen [432-step evaluation](fixtures/policy-comparison.json) is shown separately from the live step decision; new runs write to `reports/policy-comparison.json`.

## Limitations

- Synthetic readings and simulated balances only. No power equipment, real money or customer data.
- The trained DDPG controller did worse than a fixed fee in [controlled runs](experiments/results/v2/results.md).
- The zero-knowledge proof covers one subtraction, not whether a reading is true.
- No professional security audit or public deployment.

See the [15-phase verification report](docs/evidence/verification-v2.md), [72-second walkthrough](docs/evidence/incident.mp4), [demonstration guide](docs/demo.md), [case study](docs/case-study.md) and [release notes](docs/release.md).

## Try the interactive demo

After [setup](#setup-clean-checkout), build the frontend and run `node scripts/demo.mjs`.
Open [the local demo](http://127.0.0.1:18200) and press **Play replay** for the
[90-second neighborhood tour](docs/frontend-3d-plan.md). Pick a roof number,
drag the scene to orbit or switch to the household list. Use the slider's arrow
keys to step through the investigation. The recording uses synthetic data.

Select **Try the live demo** on the home page to enter the shared visitor account. Follow a
real-time simulated household, sell 100 Wh and check the receipt. The launcher also creates
temporary credentials for all six roles. See the [demo guide](docs/demo.md) for local
and hosted operation.

## Run with Docker

Copy `.env.example` to `.env`, fill both values and run `docker compose up --build --wait`. Details and what is not included are in the [release notes](docs/release.md).

## Setup (clean checkout)

Tested with Python 3.12, Node 22.14.0, npm, and PowerShell 7 (Windows PowerShell 5.1 works too). CPU PyTorch wheels are pinned for Windows x64 and Linux x64 in `requirements-lab.txt`. Both `requirements.txt` entry points use this same lock. The optional Python tick watcher needs `python-socketio[asyncio_client]` from the separate, unpinned `requirements-extras.txt`.

```sh
git clone https://github.com/YashPandit09/GridiumV2.git
cd GridiumV2
python -m venv .venv
```

Activate `.venv` (`.\.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` in Bash), then install dependencies:

```sh
python -m pip install --only-binary=:all: --require-hashes -r requirements-lab.txt
python -m pip check
npm ci --prefix backend
npm ci --prefix frontend
```

You don't need external datasets, trained weights, a chain node, circuit artifacts, API keys, or a root `npm install` to run the simulator. Only load model bundles you trust.

## Starting and stopping

```sh
python app.py
```

Wait for all three `READY` lines and open [127.0.0.1:5173](http://127.0.0.1:5173). `Ctrl+C` stops only the child processes launched by `app.py`; it refuses to kill existing listeners on busy ports and never runs installs or builds. Use `python app.py --smoke-test` for a single readiness check.

| Service | Default address | Override variable |
| --- | --- | --- |
| FastAPI engine | `127.0.0.1:8001` | `AI_PORT` |
| Socket.IO gateway | `127.0.0.1:8000` | `PORT` |
| Vite dev server | `127.0.0.1:5173` | `FRONTEND_PORT` |

If port `8000` is busy, override it before launching (`$env:PORT = '18000'` in PowerShell or `export PORT=18000` in Bash). Loopback engine traffic bypasses HTTP proxy variables automatically, while remote engine URLs keep normal proxy settings.

To serve the prebuilt dashboard from the gateway instead of Vite:

```sh
npm run build --prefix frontend
python app.py --prod
```

Open the gateway URL in `--prod` mode. Leave `RENDER` and `IS_RENDER` unset locally—those flags switch the gateway to a network-facing static bind.

### Durable storage and protected access

For replay and restart recovery, set `DATABASE_URL` to a dedicated PostgreSQL database and `REQUIRE_STORAGE=1`. Set `GRIDIUM_JOURNAL` to a private, persistent file outside the checkout. Keep the database and journal together across launches. The [recovery guide](docs/recovery.md) explains the restore drill.

For sign-in, also set `AUTH_REQUIRED=1`, a random `ENGINE_SHARED_SECRET` of at least 32 characters, the exact browser origin in `ALLOWED_ORIGINS`, and disposable identities in `LAB_USERS_JSON`. See the [protected lab settings](docs/access-matrix.md). Launch with `python app.py --prod` after building the frontend. Use loopback on a trusted machine.

## Running checks

The full test suite needs PostgreSQL tools (`initdb`, `pg_ctl`, `createdb`, `psql`, `pg_dump`, `pg_restore`) in PATH or `PG_BIN_DIR`, plus OpenSSL for the disposable certificate test. Leave `TEST_DATABASE_URL` unset. The tests create their own databases.

Build the frontend, stop any running launcher, and run `npm test` from the repo root with `.venv` active. That runs the Python engine, Node gateway/PostgreSQL/auth, and startup suites. Individual commands and security scanners are listed in [checks.md](docs/checks.md).

Run `node frontend/scripts/check-access.mjs` for a disposable sign-in test across all six roles. For the original dashboard, run `python scripts/check_browser.py` after building. It spins up an isolated lab on ports `18100` / `18101` (overridable via `PORT` and `AI_PORT`), walks the UI in Chrome or Edge (`CHROME_PATH` overrides detection), checks 48 consecutive live steps, and verifies reset deduplication across reconnect.

Against a running disposable lab, use `pwsh -NoProfile -File scripts/e2e-flight-check.ps1` (or `powershell.exe` on Windows PowerShell 5.1). Pass `-Gateway` / `-Engine` for custom URLs. Missing ZK circuit files skip proving unless `-RequireProof` is set.

## Running services manually

If startup fails or you want separate logs, run each service in its own terminal with `.venv` active for Python:

```sh
python -m uvicorn main:app --app-dir ai-engine --host 127.0.0.1 --port 8001
node backend/index.js
npm run dev --prefix frontend -- --host 127.0.0.1 --port 5173 --strictPort
```

On Windows, `ai-engine\start.bat` runs the first command. Set `AI_ENGINE_URL` for Node and `VITE_SOCKET_URL` / `VITE_GATEWAY_URL` for Vite if you change default ports.

## Documentation & evidence

The [post-v2 plan](docs/post-v2-plan.md) covers independent review, production operations,
DDPG evaluation and detector calibration.
The [frontend and 3D plan](docs/frontend-3d-plan.md) maps the incident to a guided
90-second replay, a live visitor workspace and browser acceptance checks.

The **Risk** tab on the AMM floor shows simulated exposure and surveillance. The protected operator workspace adds controls. See the [Phase 13 market policy and drill results](docs/market-policy.md).

The `/comparison` view shows the [Phase 14 experiment results](experiments/results/v2/results.md), rebuilt with `python experiments/report.py` and `python experiments/plots.py`.

Open the AMM floor at `/amm` for executed prices, simulated quotes and household fills. The [Phase 12 accounting guide](docs/portfolio.md) includes a worked session, exports and receipt checks.

- Baseline & security: [baseline.md](docs/baseline.md) · [001-baseline.md](docs/decisions/001-baseline.md) · [threat-model.md](docs/threat-model.md) · [checks.md](docs/checks.md) · [ci.yml](.github/workflows/ci.yml)
- Specs: [energy-model.md](docs/energy-model.md) · [data.md](docs/data.md) · [market-rules.md](docs/market-rules.md) · [model-card.md](docs/model-card.md) · [recovery.md](docs/recovery.md) · [access-matrix.md](docs/access-matrix.md)
- Phase records: [P1](docs/evidence/phase-1.md) · [P2](docs/evidence/phase-2.md) · [P3](docs/evidence/phase-3.md) · [Review 2–3](docs/evidence/review-2-3.md) · [P4](docs/evidence/phase-4.md) · [P5](docs/evidence/phase-5.md) · [P6](docs/evidence/phase-6.md) · [P7](docs/evidence/phase-7.md)

Originally created by the Live-Ai team (Shaunak Rane, Yash Pandit, and Sanket Deka). Historical `AegisGrid` identifiers remain in older imported files.

## License

Gridium-owned code is available under the [Apache License 2.0](LICENSE).
Third-party code, libraries and datasets retain their own terms. The generated
[snarkjs verifier](blockchain/contracts/EnergyProofVerifier.sol) carries its own GPL notice.
See [data provenance](docs/data.md) for the source datasets and attribution.
