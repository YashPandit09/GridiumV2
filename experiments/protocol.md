# Phase 14 · Frozen synthetic pilot v1

Freeze these settings before reading evaluation outcomes. Do not tune on these days. Treat one independently seeded 48-step day as one observation. This is a local simulation.

## Controller experiment

Use seeds 14001 through 14010 in each of four environments. Use ordinary days, persistent cloud beginning at step 19, persistent peak demand beginning at step 32 and both events together. Reset batteries, pool (5,000 kWh and 421 simulated USDC), sixteen funded wallets (100 kWh and 100 USDC each), flexible fraction 0.30 and physical streams identically per pair. Verify physical truth digests at every step. Compare constant 134 bps, the Phase 5 rule (50 below −0.05 normalized imbalance, 300 above 0.05, otherwise 134) and a sandbox DDPG v2 actor. Train once with seed 42, warmup 256, six episodes, update interval eight. Training seeds 42, 43 and 59 through 144 in increments of 17. Validation uses 3000–3003. No exploration or learning during evaluation. Failures, nonmatching inputs and fallback actor days stay in the archive but are excluded from matched estimates. Do not activate a lab model in the service.

Primary outcome is daily unmet kWh after assumed market delivery. Also retain physical unserved energy, spill, fees, fills, reward, gross imbalance and reserve product. Compare integer reserve changes to summed inputs and outputs, retaining fees. No LP changes in this matrix. Require exact integer and physical digest agreement and absolute tolerance 1e-8 for replay floats, excluding timing.

## Independent security experiment

Freeze the fixed 134 bps policy. Replay each Phase 9 fixture at interval 24 (zero based) for the ten days in both monitoring and enforcement. Keep the same authenticated fixture admission, duplicate suppression and evidence logging in both modes. Use Phase 9 deterministic decisions only (6 kW capacity, 0–100% charge, age 30 seconds, volume 20,000 Wh, absolute price ratio deviation 0.5 and fixture boolean checks). No advisory model. Ordinary controls include weather, demand, noisy measurements, price changes and a planned withdrawal. Battery, delivery and outage represent genuine faults. Remaining positives are suspicious reports. Classification is a test label, never an attribution of intent.

Use a 100 Wh request at the focal interval. Freeze incorrect-at-incident labels for disputed, oracle, duplicate, stale, unknown, unauthorized, proof and delivery. A correct hold or denial prevents immediate posting. Battery is a sensor fault with a valid underlying trade. Count valid trades delayed, valid denials, false holds, escrow and service separately. Count immediately incorrectly settled Wh per disputed case as primary. Retain final settlement after independent reconciliation separately. A held invalid request is canceled. No physical authority is given to the detector.

## Inference and performance

Subtract baseline from candidate within each scenario and seed. Negative differences favor the candidate on the primary outcomes. Report individual pairs, mean, median and percentile 95% confidence interval of the mean from 10,000 paired-day draws with replacement, NumPy default_rng seed 140014. Never pool ticks or repeat observations as independent samples. A confidence interval spanning zero is inconclusive. Suppress ratios and percentages. Report all-zero outcomes and deterministic fixture effects directly. For imprecise controller comparisons (interval width over 1 kWh/day), extend all controllers in that scenario with seeds 14011–14030 once, report the initial and extended results separately and retain uncertainty.

Use three local repetitions for proof generation, verification and transaction receipt timing. Report failures. Browser load uses a ten-second warmup, one viewer for 120 s, five for 300 s, fifteen for 300 s and one 1,800 s streaming replay with reconnect. Use one local clock, separate Socket.IO connections, read-only browser clients and temporary PostgreSQL. Collect latency, queue and resource samples. Stop below 512 MiB available memory. Require p95 below 1,000 ms at 15 viewers and no duplicate financial effects. No claim about public capacity.
