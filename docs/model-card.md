# Gridium fee controller · model card

## Purpose and authority

The local simulation can use a frozen DDPG actor to recommend one fee per interval. It has no order, settlement, permission or hold authority. The default demo uses a fixed 134 bps until an operator approves a compatible release. The optional online experiment must run in a separate lab with synthetic inputs. Leave ENABLE_ONLINE_LEARNING unset in demonstrations. The comparison always disables updates and exploration.

The ordered float32 vector is grid load, generation, imbalance, energy reserve, stable reserve, spot price and aggregate state of charge. Divisors are 150 kW, 150 kW, 150 kW, 10,000 kWh, 1,000 USDC, 2 USDC/kWh and 100 percent. Imbalance is clipped to [−1, 1] and the rest to [0, 1]. The actor outputs one normalized value. Convert it once into a fee fraction between 0.001 and 0.05. Snap to 10–500 integer basis points before settlement. For example, 0.0134 is 1.34 percent or 134 bps.

Reward equals the balance score minus a waste penalty and a price volatility penalty. Their respective weights are 1, 0.5 and 0.3. Unmet and spill estimates assume obligations are delivered. Always compare the separate physical readings. A higher reward does not establish a physical energy saving.

## Train, review and activate

Use the pinned lab from the repository root. The commands below write only to the local model store and ignored training or report files. No public service is required.

```sh
python ai-engine/train_agent.py --episodes 6 --warmup 256 --update-every 8 --seed 42
```

Inspect ai-engine/models/candidates/candidate.json, the episode log ai-engine/training_log.csv and its companion training_log.updates.csv. Review the data identity, source revision, training and validation seeds, all losses, reference statistics, fixed-input reload and evaluation plan. The trainer prints the SHA-256 of the candidate manifest. Record the digest independently in the review. Reject a mismatch, incomplete evidence or an unexplained regression. A digest verifies identity, it does not establish trust in the author.

Only after review, substitute the recorded 64-character lowercase digest for REVIEWED_DIGEST and run the following commands.

```sh
python ai-engine/model_registry.py ai-engine/models/candidates/candidate.json --sha256 REVIEWED_DIGEST
python ai-engine/evaluate.py --seeds 100 101 102 --output reports/policy-comparison.json
```

Approval validates schema 2, feature order, normalization, fee bounds, provenance, schedule, validation results, weight checksum, shape, finiteness and probe. It copies the candidate to models/releases/REVIEWED_DIGEST and atomically replaces models/approved-manifest.json. Only that pointer under the configured store can select a live model. Operators must restrict write access to the pointer and releases. This local lab assumes a trusted filesystem and provides no independent identity service. Candidate files can be replaced by later training. Releases remain available.

Restart the demo and compare /health, /policy-status and /tick for the same run and step. Verify the loaded ID, actual decision, fallback reason, observation age, fee and outcome. The Intelligence comparison is a saved reference run. New evaluation output goes to reports by default so experiments cannot silently replace published evidence.

For rollback, use the same approval command with ai-engine/models/releases/PRIOR_DIGEST/manifest.json and the previously recorded PRIOR_DIGEST. Restart and repeat the evaluation with the original seeds. Compare fees, reward components and scenario digests. Exclude latency from equality checks. To return to the fixed baseline, take the approval pointer out of service and restart with online learning disabled. Preserve the releases.

## Data separation

The demonstration uses generator synthetic-v3.1. Training with seed 42 uses 42 and 43 for replay warmup and 59, 76, 93, 110, 127 and 144 for six episodes. Calibration uses four distinct synthetic days starting at seed 3000, skipping training identities. The evaluator rejects those training and calibration seeds.

For CSV work, pass --source csv --data PATH to training and evaluation. Use timezone-aware, consecutive 30-minute rows, 48 observations per day, physical solar_kw and load_kw, chronological train and eval labels and no imputed rows in selected profiles. The unlabelled bundled sample is training only. Split labels select partitions before day slicing. Evaluation days must come later and must have different physical profile digests. Check source provenance before review. Relabelling or perturbing a training series cannot create independent research evidence.

## Monitoring and intervention

| Condition | Response and evidence |
| --- | --- |
| Missing, malformed, incompatible, changed or out-of-store release | Use 134 bps and report the load failure. Legacy three-input actors cannot activate. |
| Invalid shape, out-of-range values, nonfinite inputs or observation age at least 1,500 ms | Use 134 bps and record the reason. Record names at bounds separately from invalid values. |
| Failed, nonfinite, out-of-range or late inference | The serving thread waits up to the remaining 20 ms budget. A busy worker cannot queue another request. Discard late output and use 134 bps. This is a software timeout, without a hard real-time guarantee. |
| Distribution shift | Compare non-overlapping 12-step means of seven features, fee, reward, estimated unmet and spill, and the fraction of inputs at bounds against 16 calibration windows. Use standard deviation floors and the larger of 2.5 or the calibrated 99th percentile of absolute standardized deviations. |
| Repeated deviation | One window sets watch. A second consecutive window with the same affected metric sets review. Fallback breaks continuity. Inspect scenario, clock, weather and load changes before considering rollback. The monitor never retrains. |

The policy review tests exercise failure, recovery, busy-worker handling, sustained drift, overlapping data, rollback and the published traces. See the [evidence and limitations](evidence/phase-5.md).
