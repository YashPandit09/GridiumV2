# Gridium after v2.0.0

These are proposed work packages and acceptance criteria. The team still needs to
assign people, dates and budget. The interactive demo uses synthetic data and test
balances. Keep real payments, equipment and customer records out of scope.

| Order | Accountable role | Deliverable | Decision |
|---|---|---|---|
| 1 | Release lead and independent assessor | Signed scope, findings and retest report | Approve the reviewed scope or keep it restricted |
| 2 | Platform engineer | Staging environment, alerts, capacity and recovery evidence | Open access to a larger audience only after drills pass |
| 3 | ML lead and market reviewer | Frozen policy comparison and model card | Retain the baseline or approve a shadow trial |
| 4 | Detection lead and incident reviewer | Calibrated detector and paired replay report | Keep advisory or approve a limited operator trial |

Begin the audit engagement and monitoring work together. The two model studies can
run offline in parallel. Require separate approvals for policy and detection changes.

## 1. Independent security audit

1. Select an assessor who did not implement the system. Agree on the commit, deployment
   boundary, authorized test environment, rules of engagement, evidence handling,
   remediation window and retest. Use a disposable isolated lab with synthetic fixtures.
2. Supply the [trust boundaries](threat-model.md), [role matrix](access-matrix.md),
   [recovery procedure](recovery.md), [proof scope](proof-scope.md), dependency inventory,
   CI results and deployment diagram. Document the hosted and local profiles separately.
3. Request review of identity and session lifecycle, cross-household isolation, signed
   meter provenance, private exports, settlement accounting, contract privileges,
   proof assumptions, dependency controls, logging and recovery. Record exclusions.
4. Triage findings by impact and likelihood. Assign an owner, target date, regression
   test and fix commit to each. Require independent closure of all critical and high
   findings before broadening access. Document residual risk and explicit acceptance
   by a named owner. Keep sensitive evidence private and publish only an approved summary.

## 2. Production monitoring and infrastructure

Start with one simulation writer, a private engine, managed PostgreSQL and a persistent
journal. Maintain separate staging and production secrets. Pin the image and schema
together and test old and new versions against disposable backups. Confirm that a
restart cannot create a second writer before enabling automatic recovery.

| Signal | Proposed starting condition | Operator response |
|---|---|---|
| Feed age and step continuity | Age over 1.5 s for 30 s or an unresolved gap | Hold writes, inspect engine and replay missing observations |
| Response processing and queue depth | p95 exceeds 250 ms for 5 minutes or backlog grows for 3 samples | Compare DB latency with engine response time and viewer counts |
| Settlement and storage | Any duplicate effect, mismatch or non-writable ledger | Stop settlement and run the recovery checklist |
| Capacity and cost | Disk above 70% or forecast above approved budget | Review retention, bound traffic and suspend excess workloads |

Export aggregate metrics to Prometheus and Grafana. Trace slow operations with
OpenTelemetry only after removing user IDs, credentials, payloads and device values.
Measure CPU, memory, disk growth per simulated day, reconnects and failed requests.
Route alerts to a designated on-call owner. Propose a 15-minute recovery time and
zero lost acknowledged settlements. Validate these targets in two timed restore drills.
Record actual results before promising an SLA. Test a rollback, a credential rotation
and the [1/5/15-viewer and endurance profile](../experiments/load.md) in staging.
Define a retention policy and test archive recovery before deleting any history.

## 3. Improve the DDPG controller

The [v2 paired results](../experiments/results/v2/results.md) show higher unmet energy
under DDPG in every environment. On 30 ordinary days it added 9.3495 kWh per day
relative to the 134 bps policy. The rule reduced unmet demand by 3.9807 kWh per day.

1. Reproduce v2 with `python experiments/verify_archive.py`. Freeze v2 as evidence.
   Register new disjoint training, tuning and final evaluation seeds before fitting.
2. Inspect fee sensitivity, action clipping, replay coverage and reward components.
   Compare changes to observation scaling, reward weights, exploration and training
   duration one at a time. Train at least five independent seeds per finalist.
3. Freeze the candidate before opening a new holdout of at least 30 paired days each
   for ordinary, cloud, peak and combined conditions. Use identical exogenous inputs
   for fixed, rule-based and learned policies. Report per-environment paired 95%
   intervals for unmet kWh, cost, spill, reserve violations and fallback frequency.
   Keep offline deterministic replay separate from real-time deadline tests.
4. Allow a shadow trial only if the upper confidence bound for excess unmet energy
   versus fixed is below zero in every environment, conservation holds, and cost and
   reserve limits agreed before evaluation hold. Keep the rule as a benchmark.
   If it still wins, document the gap before considering a change to the default.
   Trial recommendations without applying them. Exercise fallback and rollback first.

## 4. Reduce anomaly detector false positives

The [advisory study](evidence/verification-v2.md#detector-trade-off) recorded 110 true
positives for both configurations. Adding the detector increased false positives
from 10 to 122. Keep it advisory throughout the study.

1. Freeze the baseline, matching window, incident IDs and clean-device-window denominator.
   Separate training, calibration and holdout by device and day. Include cloud events,
   valid noisy readings, sensor faults and previously unseen scenarios.
2. Classify false alarms by device rating, time, weather and alert type. Compare
   contextual residuals, threshold calibration, repeated-window confirmation and alert
   grouping. Preserve deterministic capacity checks and explicit release controls.
3. Report paired precision, recall, false positives per 1,000 clean windows,
   false-negative counts, detection delay, legitimate trades held and duration of
   unnecessary restrictions. Separate unresolved events and undefined denominators.
4. First reproduce the 110 matches and reduce false positives to at most 10 on the
   historical fixture. Require no recall loss or increased false-positive rate versus
   rules alone on fresh holdout data, with uncertainty reported. Require a measurable
   additional benefit before enabling an operator trial. Roll back on any regression.
