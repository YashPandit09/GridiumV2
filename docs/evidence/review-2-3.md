# Phases 2 and 3 · Implementation review

Reviewed on 31 December 2026 against the Master Implementation Plan v2.0. The original handoffs are [Phase 2](phase-2.md) and [Phase 3](phase-3.md). The [original combined revision](https://github.com/YashPandit09/GridiumV2/actions/runs/52945804051) reached GitHub and passed Linux CI. This review covers the subsequent corrections.

## Phase 2 · Live telemetry

- The gateway and browser expire engine data from the original UTC observation. A record aged 1,500 ms is stale at the default threshold, even on first receipt. Live clocks must satisfy `observedAt <= receivedAt <= now`. Future times report a clock problem. A delayed or invalid packet cannot consume a step or displace the last good reading. Mock and fixture replay bypass the live clock gate. The browser threshold is configurable with `VITE_STALE_MS`. The gateway enforces its own 1,500 ms command limit.
- A failed poll invalidates any outstanding acknowledgement even if a new healthy poll arrives before the reply. The gateway checks both the original observation and the latest feed before acknowledging. Tests cover ages of 1,499 ms, 1,500 ms and 60 seconds, future timestamps, a recovery at the same step and expiry during a command.
- The gateway samples every 250 ms against a 500 ms engine interval. The cursor still reports gaps and suppresses duplicate and late steps. For versioned physics, the consumer checks the half-hour clock against the step. Invalid penalty records fail validation.
- Path commands now honor the same optional command and run identifiers as the body route. A lost feed before acknowledgement prevents a success broadcast. The client guards against stale replies and rejects wrong-source frames before they change the active cursor.
- The [saved fixture](../../fixtures/tick-v1.json) and [matching replay](phase-2/replay-node-zero.png) show episode 1, step 24, node 0, 7.82 kW solar, 1.27 kW load and 100% charge. This fixture retains the historical Phase 2 clock. New runs begin at midnight.
- A browser test exercises zero charge, ordering and gaps, command acceptance and rejection, incomplete data, wrong-source recovery, staleness, source switching and live controls. The live transport test validates 48 consecutive records, both boundary node IDs, an unknown node, unavailable trading and one reset broadcast across a reconnect.
- Deduplication is in memory and bounded. The engine remembers 512 command IDs. A rejection during a network failure cannot prove the action never ran. Retry with the same command and run IDs while retained. There is no durable history or production settlement guarantee.

## Phase 3 · Physical replay and input quality

- The previous verifier accepted a saved storage value altered by 123 kWh. Regression tests now change individual ledger fields without changing saved error counters. The verifier recomputes balances and checks limits, continuity, transfers and timestamps across the day.
- Physics 3.1 suppresses sunset noise and rejects invalid numerical inputs. The [updated daily report](phase-3.md) records a maximum aggregate error of 7.11 × 10⁻¹⁵ kWh across 48 intervals and 15 households, against a 10⁻⁶ kWh tolerance.
- The [synthetic sample](../../fixtures/sample_day.csv) produced 48 rows in one training day with no evaluation split. An optional local run on the inherited sources produced 1,632 rows with 34 distinct mapped load days, split into 23 training and 11 evaluation days. The [input manifest](../../fixtures/input-manifest.json) records the repeat with explicit regional clock assumptions, source inventory and missingness. See [publisher terms and clock limitations](../data.md). The original sources and derived private outputs are excluded from Git.
- In-memory mutations reproduced a 123 kW aggregate conflict and an extra 1 kWh grid import offset by spill. Both now fail. Independent reconciliation and a seeded dispatch replay cover these cases, invalid permissions, altered battery specifications, changed event timelines, false diagnostics and mismatched display values.
- See the [data policy](../data.md) and [energy equations](../energy-model.md). The frozen simulation day and processed external inputs are separate checks. No model was trained on those inputs as part of this review.

## Recheck across Phases 1–3

The [original baseline procedure](phase-1.md) matched all 81 imported paths and all 94 original and backup files at source revision `3234871`. With HTTP and HTTPS proxies pointing at an unavailable local endpoint, NO_PROXY empty and PowerShell 7 absent from the test PATH, the seven Windows startup checks passed under Windows PowerShell 5.1. The pre-existing listener on port 8000 remained untouched.

A separate local stress check generated each of 100 seeds twice. It varied charge and discharge limits, efficiencies, initial charge and grid permissions, injected cloud cover, meter misreporting, delivery failure and peak demand, then reset the modifiers. All pairs matched. Across 72,000 household intervals the maximum of the node, battery and aggregate errors was 7.11 × 10⁻¹⁵ kWh.

The initial Linux runs at `1eb4d27` and `fe0d4bc` read step 20 before the browser rendered step 22. [The combined fixes passed on Linux](https://github.com/YashPandit09/GridiumV2/actions/runs/52950132475). The [synchronized browser test](https://github.com/YashPandit09/GridiumV2/actions/runs/52950347695) checks an ordered status following the final late packet. This removes reliance on a 200 ms sleep.

The tested runtime and tests at `ea471e1` passed all five Linux jobs. In the [startup job](https://github.com/YashPandit09/GridiumV2/actions/runs/52950347695/job/163938623286) the live stream reached step 101 with 48 consecutive valid steps, one reset event across a reconnect, and successful shutdown. Use the workflow run for the current HEAD to check later evidence-only commits.

## Verification record

|Local check|Result|
|---|---|
|Engine, gateway and startup|71 + 12 + 7 passed. Windows used gateway port 18000 to avoid the existing listener.|
|Built dashboard and transport|9 browser scenarios, 48 consecutive steps, reconnect retry and lab cleanup passed.|
|Static checks|Both TypeScript projects, frontend and gateway lint, Node syntax and production build passed.|
|Dependency and source checks|Both active npm audits, pip check, hash-required lab audit, Ruff E9/F, medium and high Bandit and tracked secret scan passed.|

Earlier runs · [Energy replay CI](https://github.com/YashPandit09/GridiumV2/actions/runs/52945990597) · [Data alignment CI](https://github.com/YashPandit09/GridiumV2/actions/runs/52946168990) · [Telemetry CI](https://github.com/YashPandit09/GridiumV2/actions/runs/52946530737) · [Live transport and browser CI](https://github.com/YashPandit09/GridiumV2/actions/runs/52946943664)

For rollback, use `git worktree add --detach ../Gridium-prior-review 528f86b` and the documented install, build and smoke test in that separate directory. This checkpoint predates the observation-age and replay fixes. Keep it for comparison only. The earlier per-phase rollback points remain in their handoffs.

See [reproduction commands and deferred work](../checks.md). The TestClient warning and large frontend bundle remain. Proving artifacts are absent. The chain lock stays quarantined. Phase 4 has not started.
