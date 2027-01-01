# Phase 9 · Cyber resilience lab evidence

Regenerated from `ai-engine/evaluate_security.py` into [security-replay.json](../../fixtures/security-replay.json) using Python 3.12 and `scikit-learn` (threshold `0.6515388973865985`; note `requirements-security.txt` pins `1.7.2` while this local host ran `1.9.0`, reproducing the exact single-day counts).

## Detection evaluation (advisory ML kept non-enforcing)

Training seeds: `101–112`. Validation seeds: `201–206`. Disjoint held-out seeds: `913, 301–309` (10 days, 8,160 intervals).

| Scope | Detector | TP | FP | TN | FN |
| --- | --- | ---: | ---: | ---: | ---: |
| Primary seed `913` | Deterministic rules | 11 | 1 | 804 | 0 |
| Primary seed `913` | Rules + Isolation Forest | 11 | 36 | 769 | 0 |
| 10 held-out days | Deterministic rules | 110 | 10 | 8,040 | 0 |
| 10 held-out days | Rules + Isolation Forest | 110 | 122 | 7,928 | 0 |

Across 10 independent held-out days, the advisory Isolation Forest produced 112 additional false positives without detecting any extra incident. Keeping it advisory is confirmed.

## Matched financial recovery and escrow reconciliation

Every scenario (including `cloud` and `disputed`) submits the exact same 100 Wh `energy_to_stable` order at interval 24 through `SimulatedMarket` (`ai-engine/market.py`), with duplicate submission checks, explicit escrow tracking, and asset/invariant conservation verification (`asset_totals() == initial_totals`, `k >= initial_k`).

| Scenario | Observation | Enforcement | Recovery | Mode | Posted Wh | Delivered Wh | Final escrow Wh | Reconciled |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |
| `cloud` | `eligible` | `eligible` | — | `not_applicable` | 100 | 100 | 0 | Yes |
| `disputed` | `eligible` | `held` | `released` | `simulated_operator_approval` | 100 | 100 | 0 | Yes |
| `battery` | `eligible` | `held` | `released` | `simulated_operator_approval` | 100 | 100 | 0 | Yes |
| `delivery` | `pending reconciliation` | `pending reconciliation` | `review required` | `manual_review_required` | 0 | 0 | 100 | No |
| `outage` | `denied` | `denied` | — | `not_applicable` | 0 | 0 | 0 | Yes |
| `duplicate` | `denied` | `denied` | — | `not_applicable` | 0 | 0 | 0 | Yes |

`delivery` no longer books delivered energy or zeros final escrow while reconciliation is pending. Recovery gate assertions (`backend/security/response.js`) explicitly verify that non-operator (`analyst`), stale follow-up, and unreconciled attempts all return `review required`; only an authorized `operator` with fresh clean reconciled follow-up returns `released`.

## Limitations

- Offline synthetic fixture evaluation with a deterministic single-order template per interval; does not model continuous multi-household order books or live gateway latency.
- `simulated_operator_approval` represents automated replay of the policy gate, not a human operator decision.
