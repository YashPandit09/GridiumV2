# Gridium v2 verification against the 15-phase plan

**Decision.** The local synthetic demonstration is reproducible. Final independent acceptance remains open.
This review starts at GridiumV2 `179b15d`. The [tested code](https://github.com/YashPandit09/GridiumV2/commit/ddf23f1)
includes the fixes and measurement tools. The [packaged release checks](https://github.com/YashPandit09/GridiumV2/actions/runs/53164929448)
and [contract checks](https://github.com/YashPandit09/GridiumV2/actions/runs/53164929365) passed at `ce63305`.
The Live-Ai predecessor is a separate repository.

| Phase | What was verified | Evidence or limit |
|---|---|---|
| 1. Startup | Seven startup tests, failed dependency handling and cleanup | [Baseline](phase-1.md) and clean Linux CI |
| 2. Telemetry | 48 consecutive steps, zero-charge households, command acknowledgments, reset and reconnect | [Contract](phase-2.md) and browser regression |
| 3. Energy | Seeded physics, battery bounds and balance tests | [Energy evidence](phase-3.md) |
| 4. Fees | Threshold behavior, integer quotes and accounting | [Controlled examples](phase-4.md) |
| 5. Learning | Training, reload, fallback and matched evaluation | [Model evidence](phase-5.md). DDPG had higher unmet demand than fixed fees in all four v2 environments. |
| 6. Recovery | Database dump and restore, outage handling and duplicate delivery | [Storage evidence](phase-6.md) and Compose rollback |
| 7. Access | Six roles, signed readings, expiry and access denials | [Access evidence](phase-7.md) |
| 8. Investigation | A 28 kW reading on a 6 kW device, blocked 100 Wh sale, fresh 4 kW reading, release and same ID in the auditor export | [Walkthrough and transcript](../demo.md#recorded-walkthrough). The sale was rejected, never queued for automatic settlement. |
| 9. Detection | Replayed all 170 deterministic security scenarios | [Detection study](phase-9.md). Retrained the advisory model with pinned scikit-learn 1.7.2 and matched the complete fixture across 8,160 held-out intervals. |
| 10. Settlement | Local custody, balances, receipt and pause tests | [Local contracts](../contracts.md) |
| 11. Proof | Browser proof and deposit, replay rejection, missing artifacts and edited evidence | [Proof scope](../proof-scope.md). Arithmetic cannot establish sensor authenticity. |
| 12. Terminal | Worked portfolio, candle rollover, stale recovery, reload, grid navigation and two exports | [Accounting](../portfolio.md) |
| 13. Risk | Breaker transitions and drawdown across unpriced intervals | [Policy](../market-policy.md). A deposit previously hid a 5% loss. The regression covers both directions of cash and energy movement. |
| 14. Experiments | Rebuilt the summary and matched all 360 controller days excluding latency, plus all 170 security cases | [Archive](../../experiments/results/v2/results.md) and [timing](phase-14.md) |
| 15. Release | Isolated CI build, rollback to `179b15d`, one stored fill after retry, captioned video and commit links | [Release evidence](phase-15.md). Independent reviewer and owner decisions remain open. |

## Detector trade-off

The 10-day [advisory study](../../fixtures/security-replay.json) reproduced threshold 0.6515388973865985.
Rules alone flagged 110 true positives and 10 false positives. Combining them with the advisory detector
still flagged 110 true positives but increased false positives to 122. Keep the model advisory.
This comparison is separate from the 170-case settlement replay.

## Repeat the local checks

Follow the [setup guide](../../README.md) with PostgreSQL tools, Chrome and the Python lab active.
The final local counts were 122 engine, 40 gateway, 7 startup and 9 contract tests. Browser drills
are counted separately. Four consecutive protected drills passed after the incident changes.
A transient HTTP 503 was observed during review. The route now retries explicitly aborted transactions
only. The original database error code was unavailable, so the precise cause remains unconfirmed.

```sh
npm run lint --prefix frontend
npm run build --prefix frontend
npm test
npm run analyze --prefix blockchain
npm test --prefix blockchain
python scripts/check_browser.py
node frontend/scripts/check-terminal.mjs
node frontend/scripts/check-access.mjs
python experiments/verify_archive.py
```

For the proof browser drill, follow [the fresh local deployment procedure](../proof-scope.md).
For chart and queue sampling, use [the load harness](../../experiments/load.md).
Vite still reports large chunks and Starlette warns about the test client's HTTP dependency.
The interface targets desktop browsers. Without WebGL, a keyboard-accessible list provides all 15 households.

## Load rehearsal

[Raw observations](phase-14-load.ndjson.gz) and [summary](phase-14-load.json) cover a warmup, one,
five and fifteen authenticated viewers and a 30-minute replay with two reconnects. Run ID
`ce152e17-b903-4289-9d17-85b4c3f2fc6b` used one Chromium page, independent sockets and a temporary
PostgreSQL cluster on Windows. The host also ran development tests during the rehearsal.

- At 15 viewers the median was 147 ms and p95 was 264 ms across 8,864 observations. No gaps or
  duplicate ticks occurred in that stage. Sampled gateway queues were empty. Five-second samples
  cannot exclude brief spikes. These figures apply to lightweight viewers on this machine.
- During endurance, all 357 rolling chart checks matched 500 intervals through step 4,982. The live
  socket missed step 2,069 within one connection and step 4,755 during a reconnect. The chart
  reconstructs history from the database, so it can include intervals missed by the live feed.
- The final uniqueness query counted 29,245 distinct fills, commands and deliveries. A second query
  compared 29,254 stored fills against the engine with zero missing or inconsistent receipts.
  The nine extra rows arrived between queries. Subsequent harness versions derive both metrics
  from a single read and fail on any duplicate or inconsistent receipt.

To recompute the summary, decompress the raw gzip to a temporary NDJSON file and call
`load_summary(path)` in [report.py](../../experiments/report.py). The harness did not measure 15
simultaneous 3D dashboards or public network performance.

The post-fix five-stage smoke run compared 174 fills from one snapshot, with 174 unique commands
and deliveries and zero mismatches. Only the short test was repeated after the counting change.
