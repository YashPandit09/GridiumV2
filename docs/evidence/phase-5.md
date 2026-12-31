# Phase 5 · training, model approval and policy evaluation

## Worksheet D

| Field | Evidence |
| --- | --- |
| Scope | One environment, two input modes, scalar fee, reproducible training, frozen evaluation, explicit fallback and monitoring. |
| Source | [Training revision ab203d8](https://github.com/YashPandit09/GridiumV2/commit/ab203d8). Phase 4 settlement fixes are in [cc23476](https://github.com/YashPandit09/GridiumV2/commit/cc23476). |
| Acceptance tests | [DDPG interface](../../ai-engine/tests/test_ddpg.py), [policy review](../../ai-engine/tests/test_policy_review.py), [browser checks](../../frontend/scripts/check-ui.mjs), [market review](../../ai-engine/tests/test_market_review.py). |
| Evidence | [432 aligned decisions](../../fixtures/policy-comparison.json), [CPU synthetic manifest](phase-5/cpu-synthetic-candidate.json), [36 update records](phase-5/cpu-synthetic-training.updates.csv) and [all four sets of logs](phase-5/). |
| Reproduction and recovery | Follow the [model card](../model-card.md) for operator approval, frozen comparison, thresholds and rollback. No weights or active approval pointer ship in Git. |
| Remaining scope | In-memory simulation only. P1-07, P1-08 and P1-09 remain in the [risk register](../checks.md). Keep chain tooling quarantined. |
| Gate | Require passing engine, gateway, frontend, security and startup jobs on the exact [main revision](https://github.com/YashPandit09/GridiumV2/actions). Phase 6 stays closed. |

## Training and independent recheck

Both Windows CPU (PyTorch 2.16.0+cpu) and NVIDIA RTX 3050 6 GB (PyTorch 2.5.1+cu121) ran Gymnasium checks and six episodes per source after 256 warmup transitions. Updating every eight steps yielded 36 finite gradient updates for each of the four runs. Each run stored separate episode summaries, raw losses and a candidate manifest. A temporary review store was used for verification. No demonstration model was promoted. The published audit copies label checksums with the sha256: prefix. Use the original local manifest and weights for deployment.

| Source | Final critic loss | Final actor loss | Probe and reload | Mean evaluation fee |
| --- | ---: | ---: | ---: | ---: |
| Synthetic | 0.010686 | −0.526638 | 192 bps | 194.35 bps |
| Two-day CSV smoke test | 0.007504 | −0.593920 | 189 bps | 191.76 bps |

For the CSV smoke check, label the 48 bundled sample rows train with imputed=False and duplicate them as the following UTC day with load multiplied by 1.08 and label eval. This deliberately derived input checks partition handling only. It provides no evidence of performance on new data. The published comparison below uses independent synthetic seeds instead.

Two passes on each device agreed on all 432 scenario digests, fees, modes, reward components and rewards per source. Every approved evaluation completed with zero fallback decisions. Timing varies by device. The runs use different PyTorch builds and cannot support hardware speed claims.

## Frozen comparison

Seeds 100, 101 and 102 each cover one day with cloud cover at zero-based interval 18 and peak demand at 31. Each policy sees the same physical history. Exploration and learning are disabled. Values below are means of episode totals except fee (per step) and fills (sum across days).

| Policy | Reward | Fee, bps | Estimated unmet, kWh | Estimated spill, kWh | Volatility penalty | Fills |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed | 30.7964 | 134.00 | 575.7832 | 0.0021 | 0.0154 | 682 |
| Frozen rule | 31.1579 | 107.93 | 562.8302 | 3.0685 | 0.0166 | 733 |
| DDPG | 30.3270 | 194.35 | 587.9175 | 2.0698 | 0.0137 | 612 |

The rule scored highest in this small comparison. DDPG had lower price volatility penalties and larger estimated unmet energy. The market allocates obligations. Physical demand, spill and shortage are separately recorded. Broader performance conclusions require later evaluation.

## Intervention checks

A missing or invalid release, stale input, failed actor, nonfinite output, delayed decision and blocked worker select 134 bps. Tests match API and tick decisions to the pre-action vector, verify later recovery and check all 491 basis-point values through the display boundary. The browser exercises an explicit 21 ms fallback and distinguishes the loaded model from the applied baseline. Monitoring escalates repeated feature, fee and outcome deviations. A controlled switch to a second actor and back reproduces the prior day's fees and reward components.

The historical [dashboard screenshot](phase-5/intelligence.png) predates the added per-step outcome and drift panel. The automated browser checks cover the current interface.
