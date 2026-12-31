# Phase 3 · Physical model and reproducible data

## Worksheet D · Phase handoff

|Field|Completed record|
|---|---|
|Objective|Phase 3. Establish correct bus-side energy units (`kW * 0.5h`), battery limits and efficiencies, seeded replay without unrecorded half-hours, truth/reported separation, and documented data provenance.|
|Branch and starting point|GridiumV2 `main` after Phase 2 local close at `0637f41`. Phase 3.1–3.2 committed at `da51351`; Phase 3.3, companion fixtures, tests and this handoff complete Phase 3.|
|Prerequisites|Phase 2 verified (see [combined review](review-2-3.md)), Python 3.12 (`requirements-lab.txt`), Node 22.14, npm.|
|Task 1 · Fix energy balance|[physics.py](../../ai-engine/physics.py) (`physicsVersion = "3.1"`), [aegis_env.py](../../ai-engine/aegis_env.py), [energy-cases.json](../../fixtures/energy-cases.json), [test_energy.py](../../ai-engine/tests/test_energy.py). Bus-side conservation checked unrounded against tolerance `1e-6 kWh` across unit charge (50%→60%, 95%→100% + 0.5 kWh spill), 90% charge/discharge efficiency, shortfall, rate limits, empty/full batteries and internal neighbor exchange (`line_loss_kwh = 0.0`).|
|Task 2 · Replayable day|[scenarios.py](../../ai-engine/scenarios.py), [day.json](../../fixtures/day.json), [main.py](../../ai-engine/main.py), [tick.v1.json](../../schemas/tick.v1.json). Four independent NumPy `SeedSequence` streams (`household`, `solar`, `load`, `event`). `AegisEnv.reset(seed=...)` uses `physics.observe()` without consuming an unrecorded half-hour (`step 1` = `2000-01-01T00:00:00.000Z`, `hour = 0.0`). Nighttime solar generation is strictly `0.0 kW`. `malicious_actor` and `set_reported_generation()` alter only reported meter readings; `main.snapshot()` strips `truth` before publishing public ticks.|
|Task 3 · Data provenance|[preprocess_data.py](../../ai-engine/preprocess_data.py), [data.md](../data.md), [sample_day.csv](../../fixtures/sample_day.csv). Replaces naive positional slicing with local half-hour slot alignment (`0..47`), labels cross-date merges `syntheticCombination = true`, defaults to causal forward-fill (`allow_future_fill=False`), splits strictly by calendar day before fitting normalizers, records missing/imputed/clipped counts, and runs offline with `--sample`.|
|Evidence and run ID|[Combined review and CI runs](review-2-3.md). Fixture `day.json` (seed 42, 48 intervals, maximum aggregate error `7.11e-15 kWh`).|
|Regression and skips|Phase 1 & 2 regressions (`test_baseline.py`, `test_telemetry.py`, `gateway.test.cjs`, `stream.test.js`, `test_startup.py`) all pass. `test_paired_fees` continues to characterize fee insensitivity (`P1-05`) until Phase 4. Proof generation remains skipped when circuit artifacts are absent.|
|Recovery|Check out `0637f41` in a detached worktree to return to the Phase 2 close state (legacy `physics.py` and `SIM_START = 00:30`). Run `npm test` after switching.|
|Excluded scope|Phases 4–15: AMM quote precision/swaps/dispatch (`POST /swap`), DDPG training/interface unification, database storage, auth, SOC, anomaly detection, contracts, ZK proofs and battery aging.|
|First unresolved item|`P1-05` / `P1-03` (Phase 4: common integer quote, fee-responsive household dispatch and simulated `POST /swap`).|

Decision: Ready to advance

This decision closes Phase 3 only. Do not begin Phase 4 without explicit authorization.

## Daily energy report · `fixtures/day.json` (`seed = 42`, `normal`, `physicsVersion = "3.1"`)

|Metric|Value (48 × 0.5 h = 24 h)|
|---|---|
|Intervals|48 (`day-42-i00` .. `day-42-i47`)|
|Generation|`684.181046 kWh`|
|Requested load|`979.050248 kWh`|
|Served load|`622.203163 kWh`|
|Unserved demand|`356.847086 kWh` (`requested - served`)|
|Charge accepted at bus|`204.609874 kWh` (loss: `20.460987 kWh`)|
|Discharge delivered at bus|`256.858998 kWh` (loss: `28.539889 kWh`)|
|Spill / curtailment|`114.227007 kWh`|
|External import / export|`0.0 kWh` / `0.0 kWh`|
|Internal neighbor trade|`0.0 kWh` (all 15 houses share diurnal solar/load peaks in seed 42; peer transfer verified in `neighbor_trade` fixture)|
|Line loss|`0.0 kWh`|
|Max aggregate balance error|`7.11e-15 kWh` (tolerance `1e-6 kWh`)|
|Max node balance error|`4.44e-16 kWh` (tolerance `1e-6 kWh`)|
|Max battery state error|`4.44e-16 kWh` (tolerance `1e-6 kWh`)|

The sunset correction reduced generation by about 0.581 kWh. See the [original 3.0 handoff](https://github.com/YashPandit09/GridiumV2/blob/b018954/docs/evidence/phase-3.md) for that version’s report. Values in this table are independently rounded after verification.

## Follow-up checks

`fe0d4bc` verifies configured permissions and independently checks aggregate power and each displayed reading. `dcac4eb` adds the [input manifest](../../fixtures/input-manifest.json), source quality checks and timezone handling. See the [review](review-2-3.md) for reproducible evidence.

## Original verification summary · 31 December 2026

- `python -m pytest -q ai-engine/tests` → **21 passed, 1 warning** (Starlette `httpx` TestClient deprecation only).
- `node --test backend/test/gateway.test.cjs backend/tests/stream.test.js` → **8 passed, 0 failed**.
- `python -m pytest -qs tests` (`PORT=18000`) → **7 passed in 36.91s**.
- `python ai-engine/preprocess_data.py --sample` (writing to temp dir) → **48 rows, `syntheticCombination=False`, exit 0**.
- `python -m pip check` → `No broken requirements found.`
- `ruff check --select E9,F app.py ai-engine tests scripts/verify_baseline.py` → `All checks passed!`
- Live Chrome E2E (`frontend/scripts/check-ui.mjs --live-url http://127.0.0.1:18080`) → **all 7 stub and live checks passed** (zero `pageerror`s / `console.error`s).

## Limitations and deferred scope

- Battery aging/degradation is deferred until licensed cycling and capacity calibration data exist.
- External grid import/export default to `False` so surplus curtailment (`spill_kwh`) and deficits (`unserved_kwh`) are visible explicitly; both are configurable on `AegisGridPhysics`.
- Fees still do not affect household dispatch or AMM reserves (`P1-05`) until Phase 4.
- Legacy `aegis_training_env.py` still uses the 3-feature state (`P1-04`) until Phase 5.
- Public `tick.v1` JSON keeps `generation` / `gridLoad` consistent with reported node readings so `shared/telemetry.mjs` passes even during `malicious_actor` runs; physical truth remains strictly inside `info["truth"]` / `env.last_truth`.
- The lab excludes the inherited blockchain lock and private datasets. [Current checks and limits](../checks.md) cover the active dependency sets.
