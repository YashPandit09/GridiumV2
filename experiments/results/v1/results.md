# Phase 14 results (synthetic pilot v1)

Rebuilt by `python experiments/report.py`. Differences are candidate minus baseline;
negative favors the candidate. A 95% interval that spans zero is inconclusive.

## Controllers: unmet kWh per simulated day against fixed 134 bps

| Environment | Sample | Candidate | n | Mean | Median | 95% interval | Verdict |
|---|---|---|---|---|---|---|---|
| ordinary | initial | rule_based | 10 | -3.1672 | -3.2810 | -3.5980 to -2.6749 | Lower |
| ordinary | initial | ddpg | 10 | 9.2949 | 9.0285 | 8.6663 to 10.0180 | Higher |
| ordinary | extended | rule_based | 30 | -3.9807 | -3.5859 | -4.8120 to -3.2721 | Lower |
| ordinary | extended | ddpg | 30 | 9.3495 | 9.2290 | 8.8626 to 9.8697 | Higher |
| cloud | initial | rule_based | 10 | -10.3148 | -9.9825 | -11.3199 to -9.3147 | Lower |
| cloud | initial | ddpg | 10 | 8.3055 | 8.2020 | 7.9378 to 8.7041 | Higher |
| cloud | extended | rule_based | 30 | -10.1200 | -10.0090 | -10.7896 to -9.4265 | Lower |
| cloud | extended | ddpg | 30 | 8.2836 | 8.2020 | 7.9853 to 8.5921 | Higher |
| peak | initial | rule_based | 9 | -2.3792 | -2.3860 | -3.9304 to -0.8411 | Lower |
| peak | initial | ddpg | 9 | 16.9110 | 17.1880 | 15.7085 to 18.1203 | Higher |
| peak | extended | rule_based | 29 | -4.2450 | -3.7650 | -5.5521 to -3.0374 | Lower |
| peak | extended | ddpg | 29 | 15.6649 | 15.5080 | 14.8158 to 16.4838 | Higher |

Excluded for actor fallback in peak: [14009]

| combined | initial | rule_based | 10 | -13.1953 | -13.7445 | -14.2072 to -12.1041 | Lower |
| combined | initial | ddpg | 10 | 11.3356 | 11.6210 | 10.5840 to 12.0591 | Higher |
| combined | extended | rule_based | 30 | -13.4624 | -13.8385 | -14.1942 to -12.7386 | Lower |
| combined | extended | ddpg | 30 | 11.4876 | 11.6850 | 11.1137 to 11.8473 | Higher |

## Security: monitoring against enforcement

170 cases, 80 disputed. Incorrectly settled Wh per disputed case: 25 observed, 0 enforced. Paired difference -25 Wh, 95% interval -25 to -25.
These are deterministic fixtures, so the interval reflects fixture design, not field variation.
Admission is offline and fixture level, not the live gateway and database.

| Cost | Monitoring | Enforcement |
|---|---|---|
| incorrectWh | 2000 | 0 |
| validDelayed | 0 | 10 |
| validDenied | 10 | 10 |
| falseHolds | 0 | 10 |
| escrowWh | 1000 | 4000 |
| postedWh | 10000 | 8000 |

## Local load

One Chromium page holding one authenticated Socket.IO connection per viewer. This measures the feed
and light rendering, not full dashboards, and says nothing about public capacity.

| Stage | Viewers | Seconds | p50 ms | p95 ms | Dropped | Across reconnect | Duplicate fills | Inconsistent fills | Min free MiB |
|---|---|---|---|---|---|---|---|---|---|
| warmup | 1 | 10 | 100 | 227 | 0 | 0 | 0 | 0 | 3420 |
| one | 1 | 120 | 172 | 280.3 | 0 | 0 | 0 | 0 | 3329 |
| five | 5 | 300 | 141 | 275 | 0 | 0 | 0 | 0 | 3306 |
| fifteen | 15 | 300 | 165 | 284 | 0 | 0 | 0 | 0 | 2955 |
| endurance | 1 | 1801 | 218 | 370.9 | 0 | 4 | 0 | 7 | 2409 |

The first endurance check read the engine's fills before the database rows, so fills committed
in between counted as inconsistent. The stage was repeated with the order reversed:
21084 stored fills compared, 0 inconsistent, 0 missing from the engine, 0 duplicated.

## Proof and chain timing

Hardhat in-process, instant mining; not a public network measurement.

| Run | Prove ms | Verify ms | Receipt ms | Gas | Failed |
|---|---|---|---|---|---|
| 1 | 140 | 3481.7 | 4.3 | 327226 | False |
| 2 | 133.9 | 12.9 | 3.2 | 327214 | False |
| 3 | 124.2 | 6.5 | 3.3 | 327214 | False |
