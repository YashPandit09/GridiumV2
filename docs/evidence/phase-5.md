# Phase 5 Evidence · DDPG training and policy evaluation

Rollback point before Phase 5: `c0a5d3f` (Phase 4 complete).

## Summary & Worksheet D handoff

Phase 5 unifies the training and serving environment onto one 7-dimensional Gymnasium contract (`synthetic` and `csv` modes), repairs DDPG action scaling (`0.0134` = `1.34%` = `134 bps`) and reward alignment, adds NIST AI RMF bundle verification and fallback controls (`model_registry.py`, `docs/model-card.md`), disables online learning by default (`ENABLE_ONLINE_LEARNING=0`), implements aligned held-out 3-policy comparison (`evaluate.py`, `fixtures/policy-comparison.json`), and adds the `/intelligence` dashboard view.

- **Decision:** Ready to advance to Phase 6 (stop requested after Phase 5).
- **Unresolved risks / next owner:** `P1-07` (auth/chain/ZK in Phases 7/10/11), `P1-08` (Starlette httpx deprecation & Vite chunk warning, Phase 15), `P1-09` (quarantined `blockchain/package-lock.json`, review due `2027-01-30`).
- **Push / Linux CI status:** Verify after pushing from a host terminal; `detect-secrets`, `bandit`, and `pip-audit` are not installed in this local Windows sandbox.

## Checklist verification

| Item | Status | Evidence |
| --- | --- | --- |
| 5.1 Unified 7-dim interface (`aegis_env.py`, `aegis_training_env.py`, `physics.py`, `ddpg_agent.py`) | Verified | `synthetic` and `csv` modes share `FEATURE_ORDER`, `observation_space` (`float32`), normalization constants, and `settle_interval()` conservation. Tested for shape, dtype, bounds, reset, and termination in `test_ddpg.py`. |
| 5.2 Training, persistence & model registry (`train_agent.py`, `model_registry.py`, `main.py`) | Verified | Short run (`--episodes 6 --warmup 256 --update-every 8 --seed 42`) completed `36` gradient updates (`final_critic=0.010676`, all finite), saved weights + SHA-256 manifest, and reloaded identically (`probe=192bps`, `reload=192bps`). |
| 5.3 Comparison mode & `/intelligence` UI (`evaluate.py`, `fixtures/policy-comparison.json`, `IntelligencePage.tsx`) | Verified | Evaluates `fixed_134bps`, `rule_based`, and `ddpg` on held-out seeds `[100, 101, 102]` with exploration & updates disabled; UI shows active mode/fallback reason, inputs, fee triplet, constraints, and comparison table/chart without fabricating reasoning. |
| Companion `docs/model-card.md`, rejection & latency fallback tests | Verified | Missing manifest, legacy 3-dim checkpoint (`incompatible_input_dim`), bad schema (`99`), tampered weights (`weights_checksum_mismatch`), nonfinite `NaN` feature, and simulated `50 ms` latency overrun (> `20 ms` budget) all visibly fall back to `134 bps` without touching balances. |

## Worked unit check (`0.0134`)

- Replay buffer normalization in `ddpg_agent.store()`: `(0.0134 - 0.001) / (0.05 - 0.001) = 0.253061` (verified in `test_action_unit_consistency_00134`).
- Display percentage: `1.34%`.
- Integer settlement fee: `134 bps`.
- Legacy 3-dim vector (`build_legacy_3dim_obs`) raises `ValueError("Expected state shape (7,), got (3,)")` in `DDPGAgent.select_action()` and falls back to `134 bps` in `PolicyController`.

## Short training & held-out comparison results

Training command (artifacts written outside repo to `%TEMP%\gridium-p5-bundle` so `.pth` is never committed):
`python ai-engine/train_agent.py --source synthetic --episodes 6 --warmup 256 --update-every 8 --seed 42`
Result: `model=ddpg-v1-s42-e6 updates=36 final_critic=0.010676 probe=192bps reload=192bps`.

Held-out seeds `[100, 101, 102]` (48 steps each, `cloud_cover` at step 18, `peak_demand` at step 31, `flexibleFraction=0.3`, exploration & updates disabled — full JSON in [policy-comparison.json](../../fixtures/policy-comparison.json)):

| Policy | Mode | Mean Reward | Mean Unmet (kWh) | Mean Spill (kWh) | Mean Price Vol Penalty | Mean Fee (bps) | Total Fills |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fixed_134bps` | `baseline` | `30.7964` | `575.7832` | `0.0007` | `0.0154` | `134.00` | `682` |
| `rule_based` | `rule_based` | **`31.1579`** | **`562.8302`** | `3.0679` | `0.0166` | `107.93` | `733` |
| `ddpg` (`ddpg-v1-s42-e6`) | `pretrained` | `30.3271` | `587.9175` | `2.0686` | `0.0137` | `194.33` | `612` |

Honest finding: the simpler `rule_based` policy outperforms the 6-episode DDPG checkpoint on held-out seeds by lowering fees to `50 bps` during deficits. Formal improvement claims wait for Phase 14.

## Verification results

- `python -m pip check`: No broken requirements found.
- `npm audit --prefix backend --audit-level=high`: `0` vulnerabilities.
- `npm audit --prefix frontend --audit-level=high`: `0` vulnerabilities.
- `node --check backend/index.js`, `node frontend/scripts/check-gateway.mjs`: passed.
- `tsc --noEmit` (`tsconfig.app.json` and `tsconfig.node.json`): passed.
- `npm run lint` (`--max-warnings=0`): passed with 0 warnings.
- `npm run build`: succeeded.
- `ruff check --select E9,F app.py ai-engine tests scripts/verify_baseline.py scripts/check_browser.py`: All checks passed.
- `pytest -qs ai-engine/tests`: **`93 passed, 1 warning`** (Starlette httpx deprecation).
- `node --test backend/test/gateway.test.cjs backend/tests/stream.test.js`: **`14 passed, 0 failed`**.
- `PORT=18000 pytest -qs tests`: **`7 passed`** (visibly logging `manifest_missing` fallback to `134 bps`).
- Browser E2E (`check-ui.mjs --live-url ... --capture-dir docs/evidence/phase-5` + `check-stream.mjs --day`): passed all checks, including `/intelligence` fallback badge, `recommend_fee_only`, comparison table, 48 consecutive live ticks through step `115`, `/quote`/`/swap`/retry/`409` conflict, reset dedup across reconnect, and clean shutdown.

## Screenshot

- [Policy Intelligence page (fallback mode & held-out comparison)](phase-5/intelligence.png)
