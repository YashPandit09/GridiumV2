# Phase 2 · Live telemetry and command contracts

## Worksheet D · Phase handoff

|Field|Completed record|
|---|---|
|Objective|Phase 2. Publish one coherent, versioned measurement from each of the 15 households through FastAPI, Socket.IO and the 3D view, repair command routing and acknowledgements, and separate live, stale, mock and replay states.|
|Branch and starting point|GridiumV2 `main` after Phase 1 close at `4961133`. Phase 2.1 committed at `e481649` and Phase 2.2 at `1256a3b`; Phase 2.3 UI, verification and this handoff complete Phase 2.|
|Prerequisites|Phase 1 closed (`Decision: Ready to advance`), Python 3.12, Node 22.14, npm, active locks (`requirements-lab.txt`, `backend/package-lock.json`, `frontend/package-lock.json`) and a Chromium browser (`CHROME_PATH` or system Chrome/Edge) for `check-ui.mjs`.|
|Task 1 · Define the tick|`ai-engine/aegis_env.py`, `ai-engine/main.py`, `schemas/tick.v1.json`, `fixtures/tick-v1.json`, `ai-engine/tests/test_telemetry.py`. Copies all 15 node snapshots before reset, emits `schemaVersion`, `runId`, `episode`, `episodeStep`, `step`, `eventId`, `simTime`, `observedAt`, `intervalHours`, `units`, `source`, `policyMode`, `settlementMode`, `feeBps`, `energyWh`, `stableMinor`, derived `batterySoc`, and legacy aliases. Verified `/state`, `/tick`, `/nodes` and `/ws` match identically on steps `1–49`, including step 48 belonging to episode 1 after reset.|
|Task 2 · Repair commands and delivery|`ai-engine/main.py`, `backend/index.js`, `backend/stream.js`, `shared/telemetry.mjs`, `backend/tests/stream.test.js`, `scripts/e2e-flight-check.ps1`. Registers `/chaos/reset` before `/chaos/{event}`, serializes commands with ticks on the single ASGI loop, validates `commandId` and `expectedRunId` idempotency/conflicts, removes random synthetic gateway events, checks Ajv schema and semantic totals, rejects duplicate/late steps without rollback, surfaces gaps, and returns HTTP `501` (`status: unavailable`) from `/execute-trade`.|
|Task 3 · Separate mock and live state|`frontend/src/providers/WebSocketProvider.tsx`, `frontend/src/store/useGridStore.ts`, `frontend/src/components/three/MicrogridCanvas.tsx`, `TopNavbar.tsx`, `DashboardLayout.tsx`, `BootSplash.tsx`, `ChaosPanel.tsx`, `SwapFeeChart.tsx`, `AmmPage.tsx`, `NodePage.tsx`, `OverviewPage.tsx`, `ZkTerminalPage.tsx`, `frontend/scripts/check-ui.mjs`. Separates gateway connection from engine freshness (`1500 ms` / 3 missed intervals default via `VITE_STALE_MS`), labels `Mock` and `Replay` sources, resets candles and events on run/source change, disables unavailable trading and stale command controls, shows amber `PROVER UNAVAILABLE`, and fixes `NodePage` card overlap and duplicate `TopNavbar` z-index.|
|Evidence and run ID|Published on `main`. See the [combined review and CI runs](review-2-3.md). Captures: [before.png](phase-2/before.png), [after.png](phase-2/after.png), [node-zero.png](phase-2/node-zero.png), [zero-soc.png](phase-2/zero-soc.png), [stale.png](phase-2/stale.png). Fixture: [tick-v1.json](../../fixtures/tick-v1.json). Schema: [tick.v1.json](../../schemas/tick.v1.json).|
|Regression and skips|At Phase 2 close, `npm test` covered 8 Python engine tests, 8 Node gateway/stream tests (including Ajv validation of `fixtures/tick-v1.json`), and 7 startup tests. Proof generation remains skipped when circuit artifacts are absent (exit 1 under `-RequireProof`). The startup CI job now runs the built dashboard with Chrome.|
|Recovery|Check out `4961133` in a detached worktree to return to the Phase 1 close state, or `1256a3b` for Phase 2 backend/gateway without the UI changes. Run `npm run build --prefix frontend` and `python app.py --smoke-test` after switching.|
|Excluded scope|Phases 3–15: physical energy balance (`kW * 0.5h`), seeded day replay, data provenance, `POST /swap` and AMM quotes/dispatch, DDPG interface repair/training, database storage, auth, SOC, contracts and ZK proofs.|
|First unresolved item|`P1-06` (Phase 3: physical energy balance, battery efficiencies, seeded replay and data provenance). `P1-04`, `P1-05`, `P1-07`, `P1-08` (remaining TestClient warning and large Vite bundle), and `P1-09` (quarantined blockchain lock) remain tracked in [checks.md](../checks.md).|

Decision: Ready to advance

Phase 3 subsequently addressed P1-06. The captures and original verification below document Phase 2 before the clock and physics changes. See [current results](review-2-3.md).

## Follow-up checks

`1eb4d27` corrects a reproduced case where a delayed measurement could authorize a command. `ea471e1` waits for rendered telemetry and an ordered end-of-sequence notification before checking duplicate and late frames. The initial Linux test had inspected the page while step 20 was still visible. The [review](review-2-3.md) records the corrected checks.

## Original verification summary · 31 December 2026

|Check|Observed result|
|---|---|
|`ai-engine/tests` (`pytest -q`)|`8 passed, 1 warning in 9.19s` (FastAPI `on_event` warnings eliminated; only Starlette `httpx` TestClient deprecation remains).|
|`backend/test/gateway.test.cjs` + `backend/tests/stream.test.js`|`8 passed, 0 failed` (includes Ajv Draft-07 schema check on `fixtures/tick-v1.json`, `19,20,20,22,21` gap/no-rollback/dedup, corrupt-frame rejection, legacy alias adapter, command freshness/ack checks, source/run isolation).|
|`tests` (`pytest -qs`, `PORT=18000`)|`7 passed in 36.89s` (busy port survival, bad config, partial launch cleanup, missing engine exit 1, live stack + flight check including `/node/0` and `/execute-trade` HTTP 501, strict proof failure, engine kill mid-run, dev and prod repeat launch).|
|Static checks|`node --check backend/index.js`, `node frontend/scripts/check-gateway.mjs` (now linting `backend/`, `shared/**/*.mjs`, and `frontend/scripts/**/*.mjs`), `tsc --noEmit` on `tsconfig.app.json` and `tsconfig.node.json`, `eslint . --max-warnings=0`, `vite build`, and `ruff check --select E9,F` all exited `0`.|
|Dependency audits|`npm audit --prefix backend` and `npm audit --prefix frontend` both reported `0 vulnerabilities` (including `playwright-core` dev dependency).|
|Headless Chrome E2E (`frontend/scripts/check-ui.mjs --live-url http://127.0.0.1:18080`)|All 7 checks passed with zero `pageerror`s and zero `console.error`s: 15 empty batteries → `0 of 15 healthy` / `0%` / `Degraded` / node `#0` match; `19,20,20,22,21` kept `Step 22`, surfaced `Missing steps 21–21`, deduplicated slash event; command `Requested` → acknowledged and `Rejected`; corrupt tick retained `Step 24`, marked `Stale`, disabled actions; watchdog marked `Stale` after 3 missed intervals (`1500 ms`); `Mock` / `Replay` isolation, disabled `Trading unavailable`, exact replay node `#0`; live stack feed advance, `cloud_cover` ack, `reset` ack, live node `#0` view.|

## Visual captures

- [replay-node-zero.png](phase-2/replay-node-zero.png) shows the saved [step 24 fixture](../../fixtures/tick-v1.json) on the reviewed dashboard. The remaining images are historical Phase 2 captures.

- [before.png](phase-2/before.png) — baseline Overview before Phase 2 (no run/episode/step/source bar, legacy node label).
- [after.png](phase-2/after.png) — live Overview showing `● Live`, `Gateway connected`, `Episode 1 · Step 43`, `Sim 22:00 UTC · 30 min`, `Policy online`, `Received 0.0s ago`, `0 of 15 healthy`, and `Inspect node #0` matching the 3D scene label.
- [node-zero.png](phase-2/node-zero.png) — live `Prosumer Node #0` view (`Episode 2 · Step 49`, `reset · cleared for step 47`, `0.13 kW solar · 1.90 kW load · 22.79% charge`, `Portfolio, trading and settlement unavailable`, clean non-overlapping card layout).
- [zero-soc.png](phase-2/zero-soc.png) — worked check with all 15 households at `0%` charge (`0 of 15 healthy`, `0%`, `Degraded`, node `#0` at `0.00% charge`, and `Stale` / `No new step` after stopping stub ticks).
- [stale.png](phase-2/stale.png) — `ZK Terminal` after `19,20,20,22,21`, rejected command, and corrupt tick (`● Stale`, `Episode 1 · Step 24`, `Invalid telemetry Missing steps 21–21`, `Rejected · Run changed or incompatible`, 1 slash in Session events and 1 in Slash Registry, `0` ZK Proofs Verified).

## Phase 2 limitations and deferred notes

- `POST /swap` remains absent (`404`) on the engine and `/execute-trade` returns `501` (`status: unavailable`) on the gateway until Phase 4.
- `Execute ZK Add Liquidity` remains legacy/experimental until Phase 11; the prover status card now reports amber `PROVER UNAVAILABLE` and `Privacy Layer: UNAVAILABLE`.
- Some legacy components remain outside the active dashboard routes.
- Live OHLC candle aggregation still buckets on wall-clock `Date.now()` (`useOhlcAggregator.ts`); event-time price/fee candle separation belongs to Phase 12.
- Check `frontend/src/providers/WebSocketProvider.tsx` ignores `stream_gap` events and detects gaps locally from its own `cursor()` to avoid flashing pre-connect gaps on newly joined clients.
- Run the browser and live transport checks together with `python scripts/check_browser.py` after the static build.
