# Gridium · Verification and handoff

## Reproduce from a fresh checkout

Use the [install instructions](../README.md) with the backend, frontend and blockchain npm locks and requirements-lab.txt. Stop any Gridium launcher first. Use a clean checkout without model weights or circuit artifacts. Reserve the development ports and ports 18080/18081 for the static test. If the default gateway is busy, export PORT=18000. Do not use a production or shared service for flight checks.

Run from the root with the lab environment active. Build before testing. `npm test` runs the engine, gateway and startup suites. The final command separately checks the built UI with a local Chromium browser and its own short-lived lab. It uses ports 18100 and 18101 unless `PORT` or `AI_PORT` overrides them.

```sh
python -m pip check
npm audit --prefix backend --audit-level=high
npm audit --prefix frontend --audit-level=high
node --check backend/index.js
node frontend/scripts/check-gateway.mjs
cd frontend
node node_modules/typescript/bin/tsc --noEmit --incremental false -p tsconfig.app.json
node node_modules/typescript/bin/tsc --noEmit --incremental false -p tsconfig.node.json
npm run lint
npm run build
cd ..
python -m pytest -qs ai-engine/tests
node --test backend/test/gateway.test.cjs backend/tests/*.test.js
python -m pytest -qs tests
python scripts/check_browser.py
node frontend/scripts/check-access.mjs
```

The frontend lint script includes `--max-warnings=0`. In Windows PowerShell 5.1, use `npm.cmd --prefix frontend run lint` from the root to avoid npm argument forwarding. The integration tests prefer PowerShell 7 and use Windows PowerShell 5.1 if necessary. For a focused rerun, use `python -m pytest -qs tests -k "missing_engine_report or live_stack_and_shutdown"` with the lab environment active.

Create the separate scanner environment once with `python -m venv .venv-checks`. Activate it with `.\.venv-checks\Scripts\Activate.ps1` on Windows or `source .venv-checks/bin/activate` in Bash. Install the check tools and run the following. Stage intended content before scanning, review the staged diff and verify that there are no unstaged tracked differences. The scanner reads tracked working files. A finding requires review before publishing. CI checks the committed tree and never publishes the scanner output.

```sh
python -m pip install -r requirements-checks.txt
git diff --cached --stat
git diff --exit-code
detect-secrets scan --no-verify > "$RUNNER_TEMP/scan.json"
python scripts/check_secrets.py "$RUNNER_TEMP/scan.json" .secrets.baseline
ruff check --select E9,F app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py scripts/check_secrets.py
bandit -r -ll -q app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py scripts/check_secrets.py
pip-audit --strict --disable-pip --require-hashes -r requirements-lab.txt
```

Reviewed public SHA-256 digests, Git revisions, and proof artifact hashes in committed evidence and manifest JSON files are recorded in `.secrets.baseline` by hashed fingerprint (never plaintext). `scripts/check_secrets.py` fails on any new or changed finding anywhere in the tree. Four reviewed annotations in the baseline verifier identify public Git revisions and aggregate file checksums. Ruff checks E9 and all Pyflakes rules. Bandit gates medium and high findings. The hosted gateway wildcard bind has one documented B104 exception. Keep hosting flags unset locally.

The install uses binary wheels and SHA-256 checks for the 44 lab pins. Use a fresh environment because pip can reuse previously installed packages. The wheel list covers CPython 3.12 on Windows x64 and Linux x86-64, including the two approved PyTorch CPU wheels. CI resolves dependencies during installation and runs pip check. The separate strict advisory scan checks the enumerated pins, using torch 2.16.0 for the CPU build because the local +cpu version lacks its own PyPI entry. It does not inspect arbitrary extras, the scanner environment or the broad legacy requirements. A hash match confirms the selected artifact, without certifying the publisher. Repo actions are pinned to full upstream commits with read-only contents access. No deployment keys or write tokens enter the test jobs. Engine, gateway and startup JUnit reports expire after seven days. See [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use) and [NIST SSDF](https://csrc.nist.gov/projects/ssdf).

## Results and interpretation

See the [Phase 7 evidence](evidence/phase-7.md), [Phase 6 evidence](evidence/phase-6.md), [Phase 5 evidence](evidence/phase-5.md), [Phase 4 evidence](evidence/phase-4.md), [Phase 2 and 3 review](evidence/review-2-3.md) and [redacted transcript](evidence/phase-1.md) for current evidence. Passing characterization tests mean the observations below reproduced. Replace each assertion with the intended behavior when its owning phase ships.

|Check|Through Phase 7|
|---|---|
|App and Node TypeScript projects|Both pass independently with no emit (`shared/market.d.mts` added). Production build succeeds with a large bundle advisory.|
|Frontend lint|Zero warnings allowed. Passes.|
|Gateway, PostgreSQL 17 & Auth|Node syntax, `check-gateway.mjs` and 26 Node tests pass across gateway/stream, real portable PostgreSQL 17.12 (`pg_dump -Fc` → `pg_restore`, T17 crash/outbox/retry/409, replay, redacted exports, outage hold), exhaustive 6-role RBAC matrix, `AUTH_REQUIRED=1` + `ENGINE_SHARED_SECRET` + live Socket.IO revocation + Ed25519 device signing + TLS self-signed rejection. CI runs isolated PostgreSQL clusters and executes both restore drills.|
|Python|109 engine tests pass covering Phases 1–5 plus cross-language Python `DeviceClient` → Node `devices.js` Ed25519 signature verification.|
|Startup|7 tests cover occupied port survival, invalid configuration, partial spawn cleanup, absent services, connected stream and engine loss, second launch and static mode.|
|Browser E2E (`frontend/scripts/check-ui.mjs`)|Playwright + Chrome passed in Phase 6 against live PostgreSQL 17 (`137` ticks, `142` events, `2` fills, `0` outbox pending, `/replay` scrubber, 48 consecutive live steps, reset deduplication across reconnect).|
|Security|Ruff E9 and F and both active npm audits report zero issues locally. `detect-secrets`, `bandit`, and `pip-audit` run on Linux CI after push.|
|Optional proving|Skipped on the explicit missing-artifacts response. Strict mode returns exit 1. No verification claim.|

Original lint locations relative to frontend/src were components/ui/BootSplash.tsx:49 and MobileGuard.tsx:15 (effect state), GlowButton.tsx:81 (suppressed type check), pages/NodePage.tsx:351 (extra memo dependency) and :353 (two random calls in render). The small fixes use a store subscription, lazy media state, a CSS variable spread and a stable demo identifier. No rules were disabled.

## Known limitations and ownership

The maintainer owns each entry through the subsystem shown. The navbar marks the lab experimental. Keep all market and proof output illustrative, use no real funds and do not publish this build as a secure application.

|ID|Observed behavior or risk|Owner and planned action|
|---|---|---|
|P1-01|**Resolved in Phase 2** (`e481649`, `1256a3b`, Phase 2.3 UI). `/state`, `/tick`, `/nodes` and `/ws` publish the same 15-node `tick.v1` snapshot with `source`, `runId`, `episode`, `step`, `eventId`, `simTime`, `observedAt` and `units`. See [phase-2.md](evidence/phase-2.md).|Engine and UI, P2.|
|P1-02|**Resolved in Phase 2** (`e481649`, `1256a3b`, `1eb4d27`). `/chaos/reset` precedes `/chaos/{event}`, commands serialize with ticks, duplicate/conflicting IDs are handled, and the gateway emits events only on verified engine acknowledgements.|API, P2.|
|P1-03|**Resolved in Phase 4** (`settlementMode = "simulated"`). Exact integer quotes (`market.py`, `shared/market.mjs`, `fixtures/quotes.json`), serialized in-memory `SimulatedMarket`, `POST /quote`, `POST /swap` (`POST /execute-trade`), `GET /swap/{commandId}`, `GET /market-ledger`, idempotency/`409` conflict, and UI integration are live. See [phase-4.md](evidence/phase-4.md).|Market, P4.|
|P1-04|**Resolved in Phase 5.** `aegis_training_env.py` wraps the unified 7-dim `AegisEnv(source="csv")`; `train_agent.py` uses scalar fee fractions `[0.001, 0.05]` and the same reward; `model_registry.py` enforces manifest/checksum/schema/dimension/latency fallback to `134 bps`; `evaluate.py` exports held-out 3-policy comparison. See [phase-5.md](evidence/phase-5.md) and [model-card.md](model-card.md).|ML, P5.|
|P1-05|**Resolved in Phase 4.** Flexible household dispatch (`dispatch.py`) responds to integer fee bps via WTP/WTA schedules; `flexible_fraction=0.3` diverges across `10` vs `500` bps while `flexible_fraction=0.0` remains invariant. See [phase-4.md](evidence/phase-4.md).|Market, P4.|
|P1-06|**Resolved in Phase 3** (`da51351`, `fe0d4bc`, `dcac4eb`). `physicsVersion = "3.1"` enforces bus-side `kW * 0.5h` accounting (`<= 1e-6 kWh`), explicit efficiencies/rate limits, strict nighttime zero solar, seeded independent RNG streams, non-consuming `reset()`, truth/reported separation, frozen `fixtures/day.json`, and provenance-tracked causal preprocessing (`docs/data.md`, `docs/energy-model.md`). See [phase-3.md](evidence/phase-3.md).|Simulation, P3.|
|P1-07|**Partially resolved in Phase 7.** `AUTH_REQUIRED=1` adds RBAC (`policy.js`), short-lived sessions/revocation/CSRF/Origin checks (`session.js`), `ENGINE_SHARED_SECRET` engine isolation, redacted `ACCESS_DENIED` logging, and Ed25519 device signing (`devices.js`, `device_client.py`). Chain P10 and ZK proofs P11 remain; keep local and synthetic. See [phase-7.md](evidence/phase-7.md), [access-matrix.md](access-matrix.md) and [threat-model.md](threat-model.md).|Access P7 (**done**), chain P10 and proofs P11.|
|P1-08|**Partially resolved in Phase 2.** FastAPI `@app.on_event("startup")` migrated to `lifespan`. Starlette `httpx` TestClient deprecation warning and large Vite chunk remain.|UI/Engine, P15. Update test client and profile bundle.|
|P1-09|Phase 10 replaced the toolbox with targeted plugins and refreshed the development lock. npm audit reported 11 low and 3 moderate findings, zero high or critical.|Chain maintainer. Limit this dependency tree to disposable loopback nodes and local test accounts. Recheck by 2027-01-30. See [contract checks](contracts.md).|

### Dependency review

The [manifest](baseline.md) records the pre-change counts. npm registry updates stayed within the existing direct dependency ranges. Overrides pin qs 6.16.1 and jsonpath's underscore 1.13.8 in the gateway, and ws 8.23.4 in the frontend. Recheck when refreshing locks. Wheel checksums were taken from PyPI release metadata and the PyTorch CPU wheel index. Recheck the hashes for both platforms on each upgrade. The strict install rejects an unlisted wheel. The first audit flagged setuptools 78.1.0. Upgrading to 84.1.0 cleared the findings and pip check passed. The separate blockchain lock is excluded from both active installs. A clear audit is a point-in-time check.

### Historical Phase 1 fee comparison before dispatch

Seed NumPy and reset AegisEnv for seeds 0–9, run 48 steps per seed at each fixed fee (0.001 versus 0.05), inject cloud cover at zero-based step 18 and peak demand at 31, and compare matching rows. Across 480 pairs the maximum absolute difference was zero for all seven observation components, reward, imbalance, price and both reserves. The reported fee differed by 0.049. Price remained 0.0842 with reserves 5000 and 421. This bounds the conclusion to the tested scenarios.

## Live telemetry and replay regression checks

The [combined evidence](evidence/review-2-3.md) records observation-age and clock checks, replay tampering tests and the cross-phase recheck. The [input manifest](../fixtures/input-manifest.json) inventories the self-contained fixtures and optional local sources. Keep external inputs and their generated outputs local.

## Recovery and next decision

Use the individual startup commands in the README for diagnostics. To compare against the original source safely, create a separate worktree with `git worktree add --detach ../Gridium-baseline a3a0f66`. Inspect it offline. The legacy launcher may clear unrelated ports. For a working Phase 1 rollback use the tested revision in the transcript. Re-run the smoke test and check the original listener before and after. No shared history rewrite is needed.

The [Phase 6](evidence/phase-6.md) and [Phase 7](evidence/phase-7.md) evidence covers the local lab. Phase 8 remains closed. Chain deployment, ZK proving and public hosting remain outside Phase 7.
