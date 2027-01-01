# Phase 9 detector card and replay

The protected lab runner workspace displays 17 offline replay fixtures. The Phase 8 operator workflow handles live manual gateway orders. Phase 9 enforcement is a counterfactual study using recorded admission outcomes and simulated transfers. The study does not invoke a proof verifier or operate network services.

Run python ai-engine/evaluate_security.py from the root with Node available. Use the Python 3.12 lab environment and install scikit-learn==1.7.2 separately after installing the hash-locked requirements-lab.txt. Regeneration writes fixtures/security-replay.json. The program repeats every scenario and checks the paired cloud case. Reset reconstructs the day from its seed.

## Inputs and matching

Use household 0, 48 half-hour observations per scenario and a 6 kW inverter. Scale the Phase 3 household output to the fixture capacity and clip at the inverter rating before applying synthetic meter discrepancies. Insert the recorded event at zero-based interval 24 and the recovery observation at 25. Each simulation has a distinct run ID. Pair predictions to hidden labels by scenario, day, household and exact interval after inference. Compare both modes with the same hard admission rules.

Isolation Forest uses 80 trees, subsamples of 128, random state 419 and feature version capacity-soc-age-volume-v1. Inputs are capacity ratio, absolute charge change in percentage points, delivery delay in seconds and the sum of trade volume in Wh across two intervals. Clean seeds 101 through 112 train the forest. Seeds 201 through 206 set the threshold at the higher 99th percentile of validation scores. Every scenario uses held-out seed 913. A larger negative score_samples value is more anomalous. Model failure returns a missing score and retains rule decisions.

## Results

| Mode | True positives | False positives | True negatives | Missed incidents |
| --- | ---: | ---: | ---: | ---: |
| Rules | 11 | 1 | 804 | 0 |
| Rules and advisory forest | 11 | 36 | 769 | 0 |

The repeated variants share one held-out source day. Counts describe 816 replay observations, with correlated windows across scenarios. Every labeled incident raised an alert in its onset interval. The price shock was the rules-only false alarm. The learned model also flagged ordinary weather-day intervals, including cloud-913-0-22. The model added 35 false positives with no additional detected incident. Keep its outputs advisory.

The paired days each consumed 64.515 kWh. The cloud control opened zero capacity cases. The 28 kW report opened one and deferred its 100 Wh fixture settlement for 30 simulated minutes. Across all fixtures, explicit violations caused three holds, zero unnecessary hold minutes and zero valid control orders interrupted. Scores alone never changed settlement state. Recovery uses a recorded operator decision after a clean next observation and simulated reconciliation. Repeated delivery of the same fixture command posts once. Values under settlements in the replay describe the fixture ledger, separate from physical household demand.

The inputs record identity, proof, delivery and authorization outcomes. They exercise response decisions. Service-level evidence for protected identities and actual operator release comes from the Phase 7 and Phase 8 tests. The resettable runner uses one device and one test day, so this study does not establish cross-device accuracy.
