# Phase 4 Evidence · Market that responds to fees

Rollback point before Phase 4: `70ee1c3`.

## Summary & Worksheet D handoff

Phase 4 delivers exact integer constant-product quoting across Python and JS/UI (`Wh` and `micro-USDC`, basis-point fees in `[10, 500]`), a serialized in-memory simulated ledger (`SimulatedMarket`) with idempotent retries, `409 Conflict` term mismatches, expiry/slippage/unknown states and separate delivery obligations, fee-responsive household dispatch (`dispatch.py`), and end-to-end `POST /quote`, `POST /swap` (`POST /execute-trade`), `GET /swap/{commandId}`, and `GET /market-ledger` routes wired into `AmmPage.tsx`.

- **Decision:** Ready to advance to Phase 5.
- **Unresolved risks / next owner:** `P1-04` (Phase 5 ML alignment & model registry), `P1-07` (auth/chain/ZK in Phases 7/10/11), `P1-08` (Starlette httpx deprecation & Vite chunk warning, Phase 15), `P1-09` (quarantined `blockchain/package-lock.json`, review due `2027-01-30`).
- **Push / Linux CI status:** See the [current CI history](https://github.com/YashPandit09/GridiumV2/actions).

## Checklist verification

| Item | Status | Evidence |
| --- | --- | --- |
| 4.1 Common integer quote (`market.py`, `shared/market.mjs`, `fixtures/quotes.json`, `AmmPage.tsx`) | Verified | Exact floor division in Python `int` and JS `BigInt`; all 6 directional cases (`10`, `134`, `500` bps) verified in both `test_market.py` and `backend/tests/stream.test.js`. |
| 4.2 Fee-responsive household dispatch (`dispatch.py`, `aegis_env.py`) | Verified | Exogenous truth frozen first; WTP/WTA clearing in ascending `nodeId` order; essential load preserved; global monotonic `_market_step` prevents episode-rollover ID conflicts. |
| 4.3 Simulated swap API & UI (`main.py`, `backend/index.js`, `backend/stream.js`, `AmmPage.tsx`) | Verified | Freshness-gated `POST /execute-trade` -> `POST /swap`; retries return original `deliveryId`; conflicting terms return `409`; `SWAP` socket event deduplicated per `(runId, commandId)`. |
| Companion `docs/market-rules.md` & `test_market.py` | Verified | State transitions (`quoted`, `accepted`, `filled`, `rejected`, `expired`, `unknown`), rounding rule, and delivery-obligation separation documented and tested. |

## Legacy discrepancy worked check (`5,000 kWh / 421 USDC`, pay `10 USDC` at `134 bps`)

| Implementation | Output | Cause |
| --- | --- | --- |
| Legacy UI | `0.840` | Swapped reserves `(421 * 10) / (5000 + 10)` |
| Legacy Solidity raw integers | `117` | Integer `k // (y + net_in)` on unscaled values, rounding remaining reserve down and zeroing fee |
| Phase 4 target integer rule | **`114,490 Wh` (`114.490 kWh`)** | `fee = floor(10,000,000 * 134 / 10,000) = 134,000`, `net = 9,866,000`, `out = floor(5,000,000 * 9,866,000 / 430,866,000)` |

## Paired household dispatch trace (WTP `86,000 micro-USDC/kWh`)

| Scenario | Fee (bps) | Essential (kWh) | Flexible (kWh) | Effective (µUSDC/kWh) | Decision | Fills | Pool Wh | Pool µUSDC | Unmet after (kWh) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `flexible_0.5` | `10` | `1.0` | `1.0` | `84,369` | `buy` (`84,200 µ → 998 Wh`) | `1` | `4,999,002` | `421,084,200` | `0.002` |
| `flexible_0.5` | `500` | `1.0` | `1.0` | `88,725` | `skip` (`price_above_wtp`) | `0` | `5,000,000` | `421,000,000` | `1.000` |
| `inflexible_0.0` | `10` | `2.0` | `0.0` | — | `skip` (`inflexible_household`) | `0` | `5,000,000` | `421,000,000` | `1.000` |
| `inflexible_0.0` | `500` | `2.0` | `0.0` | — | `skip` (`inflexible_household`) | `0` | `5,000,000` | `421,000,000` | `1.000` |

Across 480 paired steps (`test_baseline.py::test_paired_fees`, seeds `0..9`, `flexible_fraction=0.3`), `0.001` vs `0.05` produced nonzero differences in reserves, price, reward, `energyWh`, and `stableMinor`, while `flexible_fraction=0.0` matched identically outside the fee field.

## Live rollover defect caught & fixed

Running `check-stream.mjs --day` across the Episode 1 → Episode 2 boundary caught `MarketError: Command ID conflict: different order terms` (`409`) in `dispatch.py`: `AegisEnv.step()` passed the per-episode `_step_count + 1` (`1..48`), colliding with Episode 1 order IDs when `preserve_market=True`. Added monotonic `_market_step` in `ai-engine/aegis_env.py` and regression test `test_episode_rollover_preserves_market_without_dispatch_id_conflict` (120 steps, all verified against `schemas/tick.v1.json` and `shared/telemetry.mjs`).

## Closure review

The review added funded-wallet, immutable tick, quote binding, unknown-order, integrity failure and long-history regressions in test_market_review.py. The gateway test retries after 600 events. The browser check intercepts the committed response and queries the original ID before acknowledging recovery.

Independent checks covered 5,000 two-direction quotes and 2,000 account orders. Across 100 paired 48-step days (seeds 0–99) the physical histories matched. Reserves differed in 4,358 intervals and none of 9,061 sales exceeded available spill. The table above reports estimated allocation after trades. No delivery was confirmed.

## Original verification results

- `python -m pip check`: No broken requirements found.
- `npm audit --prefix backend --audit-level=high`: `0` vulnerabilities.
- `npm audit --prefix frontend --audit-level=high`: `0` vulnerabilities.
- `node --check backend/index.js`, `node --check backend/stream.js`, `node frontend/scripts/check-gateway.mjs`: passed.
- `tsc --noEmit` (`tsconfig.app.json` and `tsconfig.node.json`): passed (added `shared/market.d.mts` and literal `settlementMode` narrowing in `WebSocketProvider.tsx`).
- `npm run lint` (`--max-warnings=0`): passed with 0 warnings.
- `npm run build`: succeeded (`dist/assets/index-BcCzqx1m.js 2,173.39 kB`).
- `ruff check --select E9,F app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py`: All checks passed.
- `pytest -qs ai-engine/tests`: **`84 passed, 1 warning`** (Starlette httpx deprecation).
- 120-tick Ajv + `complete()` check across Episode 1–3: `PASS schema+complete across 120 ticks`.
- `node --test backend/test/gateway.test.cjs backend/tests/stream.test.js`: **`14 passed, 0 failed`**.
- `PORT=18000 pytest -qs tests`: **`7 passed`**.
- Browser E2E (`check-ui.mjs --live-url ... --capture-dir docs/evidence/phase-4` + `check-stream.mjs --day`): passed all stub and live checks (including mock/replay quote parity, live simulated fill `111.802 kWh` / `dlv-b6e9ae1b-213` at `s55`, 48 consecutive live ticks through step `110`, `/quote` + `/swap` + duplicate retry + `409` conflict, reset deduplication across reconnect, and clean shutdown).

## Screenshot

- [AMM Execute tab (live simulated fill & ledger)](phase-4/amm-execute.png)
