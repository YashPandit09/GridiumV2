# Gridium · Verification and handoff

## Reproduce from a fresh checkout

Use the [install instructions](../README.md) with the two npm locks and requirements-lab.txt. Stop any Gridium launcher first. Use a clean checkout without model weights or circuit artifacts. Reserve the development ports and ports 18080/18081 for the static test. If the default gateway is busy, export PORT=18000. Do not use a production or shared service for flight checks.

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
node --test backend/test/gateway.test.cjs backend/tests/stream.test.js
python -m pytest -qs tests
python scripts/check_browser.py
```

The frontend lint script includes `--max-warnings=0`. In Windows PowerShell 5.1, use `npm.cmd --prefix frontend run lint` from the root to avoid npm argument forwarding. The integration tests prefer PowerShell 7 and use Windows PowerShell 5.1 if necessary. For a focused rerun, use `python -m pytest -qs tests -k "missing_engine_report or live_stack_and_shutdown"` with the lab environment active.

Create the separate scanner environment once with `python -m venv .venv-checks`. Activate it with `.\.venv-checks\Scripts\Activate.ps1` on Windows or `source .venv-checks/bin/activate` in Bash. Install the check tools and run the following. Stage intended content before scanning, review the staged diff and verify that there are no unstaged tracked differences. The scanner reads tracked working files. A finding requires review before publishing. CI checks the committed tree and never publishes the scanner output.

```sh
python -m pip install -r requirements-checks.txt
git diff --cached --stat
git diff --exit-code
detect-secrets scan --no-verify
ruff check --select E9,F app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py
bandit -r -ll -q app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py
pip-audit --strict --disable-pip --require-hashes -r requirements-lab.txt
```

The scanner's results object must be empty. Four reviewed annotations in the baseline verifier identify public Git revisions and aggregate file checksums. Ruff checks E9 and all Pyflakes rules. Bandit gates medium and high findings. The hosted gateway wildcard bind has one documented B104 exception. Keep hosting flags unset locally.

The install uses binary wheels and SHA-256 checks for the 44 lab pins. Use a fresh environment because pip can reuse previously installed packages. The wheel list covers CPython 3.12 on Windows x64 and Linux x86-64, including the two approved PyTorch CPU wheels. CI resolves dependencies during installation and runs pip check. The separate strict advisory scan checks the enumerated pins, using torch 2.16.0 for the CPU build because the local +cpu version lacks its own PyPI entry. It does not inspect arbitrary extras, the scanner environment or the broad legacy requirements. A hash match confirms the selected artifact, without certifying the publisher. Repo actions are pinned to full upstream commits with read-only contents access. No deployment keys or write tokens enter the test jobs. Engine, gateway and startup JUnit reports expire after seven days. See [GitHub secure use](https://docs.github.com/en/actions/reference/security/secure-use) and [NIST SSDF](https://csrc.nist.gov/projects/ssdf).

## Results and interpretation

See the [Phase 2 and 3 review](evidence/review-2-3.md) for current evidence and the [redacted transcript](evidence/phase-1.md) for the tested revision, runs, service addresses and exit behavior. Passing characterization tests mean the observations below reproduced. Replace each assertion with the intended behavior when its owning phase ships.

|Check|Through Phase 3|
|---|---|
|App and Node TypeScript projects|Both pass independently with no emit. Production build succeeds with a large bundle advisory.|
|Frontend lint|Original five errors and one warning cleared. Zero warnings allowed.|
|Gateway|Node syntax, ESLint (`backend/`, `shared/**/*.mjs`, `frontend/scripts/**/*.mjs`) and 12 Node tests pass (2 gateway + 10 stream/schema/sequence/command tests). A local proxy fixture distinguishes loopback requests from a remote hostname. Health is independent of upstream availability. `/execute-trade` returns HTTP `501` (`status: unavailable`).|
|Python|71 engine tests pass including actor weight save/reload, step-by-step `/state`/`/tick`/`/nodes`/`/ws` identity across episode reset, snapshot immutability, all 4 chaos events + `/chaos/reset` idempotency/conflict checks, bus-side energy balance fixtures (`<= 1e-6 kWh`), seeded replay/variation, nighttime zero solar, truth/reported separation, non-consuming `reset()`, `preprocess_data.py` alignment/causal imputation/day-split leakage checks, legacy shape mismatch and 480 paired steps.|
|Startup|7 tests cover occupied port survival, invalid configuration, partial spawn cleanup, absent services, connected stream and engine loss (plus `/node/0` and `/execute-trade` 501 checks), second launch and static mode.|
|Browser E2E (`frontend/scripts/check-ui.mjs`)|Playwright + Chrome covers 9 stubbed and live checks (0% SoC worked check, `19,20,20,22,21` gap/dedup, command ack/reject, corrupt frame retention, mixed-source recovery, delayed and future timestamps, 3-interval staleness watchdog, `Mock`/`Replay` isolation, live advance/ack/reset/node `#0`). The live Socket.IO probe validates 48 consecutive steps and retries a reset across a reconnect.|
|Security|No tracked secret findings, selected Ruff or medium/high Bandit failures. Both active npm locks and pinned lab audit report zero known vulnerabilities at review time.|
|Optional proving|Skipped on the explicit missing-artifacts response. Strict mode returns exit 1. No verification claim.|

Original lint locations relative to frontend/src were components/ui/BootSplash.tsx:49 and MobileGuard.tsx:15 (effect state), GlowButton.tsx:81 (suppressed type check), pages/NodePage.tsx:351 (extra memo dependency) and :353 (two random calls in render). The small fixes use a store subscription, lazy media state, a CSS variable spread and a stable demo identifier. No rules were disabled.

## Known limitations and ownership

The maintainer owns each entry through the subsystem shown. The navbar marks the lab experimental. Keep all market and proof output illustrative, use no real funds and do not publish this build as a secure application.

|ID|Observed behavior or risk|Owner and planned action|
|---|---|---|
|P1-01|**Resolved in Phase 2** (`e481649`, `1256a3b`, Phase 2.3 UI). `/state`, `/tick`, `/nodes` and `/ws` publish the same 15-node `tick.v1` snapshot with `source`, `runId`, `episode`, `step`, `eventId`, `simTime`, `observedAt` and `units`. See [phase-2.md](evidence/phase-2.md).|Engine and UI, P2.|
|P1-02|**Resolved in Phase 2** (`e481649`, `1256a3b`, `1eb4d27`). `/chaos/reset` precedes `/chaos/{event}`, commands serialize with ticks, duplicate/conflicting IDs are handled, and the gateway emits events only on verified engine acknowledgements.|API, P2.|
|P1-03|**Partially resolved in Phase 2.** Random synthetic gateway events were removed and `/execute-trade` returns HTTP `501` (`status: unavailable`). Engine `POST /swap` remains absent (`404`) until Phase 4.|Market, P4. Implement and test actual simulation execution.|
|P1-04|Legacy training produces three features. The actor expects seven and rejects this shape. Its action is scalar. No training success is claimed.|ML, P5. Align observation and action contracts.|
|P1-05|No measured response to the fee outside the fee field in the paired experiment.|Market, P4. Add responsive demand and settlement before policy evaluation in P5.|
|P1-06|**Resolved in Phase 3** (`da51351`, `fe0d4bc`, `dcac4eb`). `physicsVersion = "3.1"` enforces bus-side `kW * 0.5h` accounting (`<= 1e-6 kWh`), explicit efficiencies/rate limits, strict nighttime zero solar, seeded independent RNG streams, non-consuming `reset()`, truth/reported separation, frozen `fixtures/day.json`, and provenance-tracked causal preprocessing (`docs/data.md`, `docs/energy-model.md`). See [phase-3.md](evidence/phase-3.md).|Simulation, P3.|
|P1-07|Unauthenticated routes, cross-origin access, local mock events and a development verifier preclude trusted operation.|Access P7, chain P10 and proofs P11. Keep local and synthetic. See the [risk register](threat-model.md).|
|P1-08|**Partially resolved in Phase 2.** FastAPI `@app.on_event("startup")` migrated to `lifespan`. Starlette `httpx` TestClient deprecation warning and large Vite chunk remain.|UI/Engine, P15. Update test client and profile bundle.|
|P1-09|Inherited Hardhat lock reports 19 low, 15 moderate, 20 high and 1 critical (handlebars).|Chain maintainer. Quarantine until reviewed. No install, CI execution, deploy or wallet use. Review by 2027-01-30 or before any chain work, whichever comes first. No approval to enable it by expiry.|

### Dependency review

The [manifest](baseline.md) records the pre-change counts. npm registry updates stayed within the existing direct dependency ranges. Overrides pin qs 6.16.1 and jsonpath's underscore 1.13.8 in the gateway, and ws 8.23.4 in the frontend. Recheck when refreshing locks. Wheel checksums were taken from PyPI release metadata and the PyTorch CPU wheel index. Recheck the hashes for both platforms on each upgrade. The strict install rejects an unlisted wheel. The first audit flagged setuptools 78.1.0. Upgrading to 84.1.0 cleared the findings and pip check passed. The separate blockchain lock is excluded from both active installs. A clear audit is a point-in-time check.

### Fee comparison

Seed NumPy and reset AegisEnv for seeds 0–9, run 48 steps per seed at each fixed fee (0.001 versus 0.05), inject cloud cover at zero-based step 18 and peak demand at 31, and compare matching rows. Across 480 pairs the maximum absolute difference was zero for all seven observation components, reward, imbalance, price and both reserves. The reported fee differed by 0.049. Price remained 0.0842 with reserves 5000 and 421. This bounds the conclusion to the tested scenarios.

## Live telemetry and replay regression checks

The [combined evidence](evidence/review-2-3.md) records observation-age and clock checks, replay tampering tests and the cross-phase recheck. The [input manifest](../fixtures/input-manifest.json) inventories the self-contained fixtures and optional local sources. Keep external inputs and their generated outputs local.

## Recovery and next decision

Use the individual startup commands in the README for diagnostics. To compare against the original source safely, create a separate worktree with `git worktree add --detach ../Gridium-baseline a3a0f66`. Inspect it offline. The legacy launcher may clear unrelated ports. For a working Phase 1 rollback use the tested revision in the transcript. Re-run the smoke test and check the original listener before and after. No shared history rewrite is needed.

The first remaining issue is P1-03 / P1-05 (Phase 4). A new decision to begin Phase 4 is required before implementing AMM quotes, fee-responsive dispatch or `POST /swap`. Training, database storage, auth, contracts, proving and public hosting remain outside Phase 3.
