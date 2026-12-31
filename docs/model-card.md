# Gridium DDPG Policy Model Card (NIST AI RMF · Phase 5)

## Govern · Purpose & Authority

- **Intended use:** Recommend a scalar AMM swap fee fraction in `[0.001, 0.05]` (`0.10%` – `5.00%`, snapped to integer `[10, 500]` bps) for local experimental energy-market simulations.
- **Strict authority boundary:** The fee policy **recommends a value only**. It cannot authorize market orders, modify household balances, change identity permissions, or lift holds.
- **Online learning control:** Frozen evaluation mode by default (`onlineLearningEnabled = false`). Experimental online updates require explicit `ENABLE_ONLINE_LEARNING=1` and are never run on disputed records.

## Map · Interface & Bundle Manifest

All candidate checkpoints are verified by [model_registry.py](../ai-engine/model_registry.py) against a separately approved JSON manifest before loading:

- `schemaVersion`: `1`
- `modelVersion`: human-readable revision ID (e.g. `ddpg-v1-s42-e6`)
- `inputDim` / `outputDim`: `7` / `1`
- `featureOrder`: `["grid_load_norm", "generation_norm", "imbalance_norm", "energy_reserve_norm", "stable_reserve_norm", "price_norm", "battery_soc_norm"]`
- `normalizationConstants`: `max_kw=150.0`, `max_energy_res=10000.0`, `max_stable_res=1000.0`, `max_price=2.0`, `soc_max=100.0`
- `actionUnits`: `"fee_fraction"` (`[0.001, 0.05]`; `0.0134` = `1.34%` = `134 bps`)
- `trainingSeed`, `dataDigest` (SHA-256 of training CSV or `"synthetic-v3.1"`), `sourceRevision` (Git short SHA)
- `weightsFile` (contained inside controlled store; path traversal rejected) and `weightsSha256`
- `validationResults` (episodes, warmup steps, updates completed, final losses, probe fee bps)

## Measure · Rejection & Fallback Matrix

| Condition | Decision | Evidence retained |
| --- | --- | --- |
| Wrong input size (e.g., legacy 3-dim checkpoint) | Reject load; activate `fallback_baseline` (`134 bps`) | Expected (`7`) vs received dimension, `fallbackReason` |
| Unknown schema, action units or feature order | Reject load; activate `fallback_baseline` (`134 bps`) | Mismatched field & `fallbackReason` |
| Weights missing, outside store, or SHA-256 mismatch | Reject load; activate `fallback_baseline` (`134 bps`) | `weights_file_missing` / `weights_path_outside_store` / `weights_checksum_mismatch` |
| Nonfinite observation or output (`NaN` / `±inf`) | Reject decision; emit `134 bps` fallback | `invalid_nonfinite_feature` / `invalid_nonfinite_output` without raw private readings |
| Inference latency > budget (`20 ms` default) | Emit `134 bps` fallback | `inference_latency_exceeded`, `latencyMs`, resulting fee |
| Distribution shift (`|z| > 2.5` vs validation window) | Flag feature drift for review (`drift_summary`) | Flagged feature names and z-scores |

## Manage · Comparison & Intervention

- Held-out comparison runs `fixed_134bps`, `rule_based`, and `ddpg` on identical exogenous seeds with exploration and updates disabled (`ai-engine/evaluate.py`).
- No test day influences training or tuning; formal performance improvement claims wait for Phase 14.
- **Rollback / regression:** Swap the manifest back to the prior approved revision (or remove it to force explicit `baseline-134bps` fallback) and rerun `ai-engine/evaluate.py`.
- These same artifact integrity controls apply to the Phase 9 anomaly detector.
