# Phase 13 · Local market policy

These values apply only to this simulator. They are independent of learned fee and detection settings and carry no regulatory meaning.

## Decision rules frozen before tests

For each run, freeze the pool stable/energy ratio immediately before the first confirmed swap in a 30-minute simulation step. Compare the post-fill reserve ratio with that reference after each execution. Require cumulative traded volume of at least 1,000 Wh, one observation and an inclusive decline of 10%. Record every contributing order. The trigger fill stands. The next write is blocked. A step with no fills cannot trigger. Never carry a reference across steps or reopen on a stale observation.

The minimum excludes sub-kWh noise. At constant product a 10% price drop takes roughly 5.4% of the energy reserve in net sales. This makes a useful stress test against the 5,000 kWh initial pool and ordinary small dispatches. The independent local contract uses one block as its clock. It freezes the pre-swap ratio in that block and emits the swap and transition together.

| State | Allowed activity | Exit |
|---|---|---|
| Normal | Eligible writes and reads | Confirmed market decline or operator decision |
| Restricted | Other accounts trade normally. Block the selected account's new executions and liquidity changes | Escalate to pause or begin scoped recovery |
| Paused | Reads, physical service and completed delivery releases | Reconcile and begin review |
| Recovering | Retain the existing scope and blocks | Separate authorized resume with fresh data, balanced custody and a reason |

A market pause also blocks deposits, LP withdrawals, new commitments, fee updates and penalties on the contract. Release for an already completed delivery remains available. The simulator has no pending LP requests. Quotes reserve nothing and expire or are invalidated on a control change. A submitted order either commits atomically or is rejected. A retry reads its original receipt. Reconciliation closes an absent receipt without executing it. Confirmed transfers remain in history. No inventory is earmarked for an unfilled order. The contract reverts blocked calls atomically.

The operator must review outstanding intents and obligations. The gateway syncs the journal before recovery and resume. The writer checks balance totals, pending entries, run, decision version and a current tick within 1.5 seconds. A new review is required after escalation. On chain the admin attests review with a reason and recent block number and the contract checks custody. Neither system reopens automatically.

## Measurement

Use the latest 48 half-hour intervals including the current partial interval. Missing closes stay missing. Take the sample standard deviation of consecutive log returns without bridging gaps. Report maximum peak-to-trough drawdown of combined funded wallet cash plus marked energy. Reverse swaps and external postings from current balances to reconstruct each close. For time-weighted drawdown, subtract net external flows since the previous close, valuing energy transfers at the next observed close. Unpriced intervals contribute no volatility samples. Gross exposure is the sum of absolute marked energy positions. Suppress current exposure without a current close. The largest volume share uses Wh across participating wallets. Depth is the largest sampled input on each side within 2% of spot including fees. Slippage uses matched quotes only, reversing the sign for sales. Fees remain in the input asset. Require 100 valid consecutive half-hour losses before reporting a historical 95th percentile. The 48-step panel therefore suppresses this estimate.

Surveillance reviews one step. Thresholds are 20 kWh per wallet, five orders per wallet, three active households, 5% consecutive price movement and 10% liquidity change. These are review prompts. Peak demand, planned discharge and a scheduled LP exit are controls. A correlation alone never establishes intent or triggers a neighborhood pause.

## Operator workflow

Open **AMM Floor → Risk** for the read-only live simulator. In a protected lab, sign in as the operator. Expand the surveillance rows to compare the order, delivery owner, device registration and current physical readings. An unknown device means no registration matched. Only confirmed fills count toward frequency. Check **Chain** separately for local LP supply review events.

Use a reason for each decision. Choose **restrict market** with a node number for a scoped hold or **pause market** to stop new orders across the pool. Expand the history to inspect pending and rejected IDs. Verify the feed and reconcile unresolved orders before choosing **recover market**. Confirm obligations and record a separate reason for **resume market**. If the feed fails, retain the hold and check the engine, gateway and database. Inspect the latest decision before retrying an unconfirmed request.

The two ledgers operate independently. A simulator decision does not send a transaction. The local chain admin submits the corresponding decision on that deployment. A contract review must cite one of the previous three blocks. This checks recency and custody, while the admin is responsible for verifying off-chain evidence.

## Seed 13 comparison

The [drill record](evidence/phase-13.json) uses the same seed and a separate run for each case. A planned battery discharge is represented by five 4 kWh sales from one wallet. The broad case uses four 75 kWh sales from four wallets. Each case then submits a 100 Wh probe and measures the next physical interval. Counts exclude a duplicate notification for the last sale.

| Case | Gross at post-probe spot, simulated USDC | Unique orders | Rejected | Delayed | False restrictions | Served kWh | Unmet kWh |
|---|---:|---:|---:|---:|---:|---:|---:|
| Planned discharge | 131.9722 | 6 | 0 | 0 | 0 | 12.0119 | 0 |
| Broad decline | 97.4948 | 5 | 1 | 0 | 0 | 12.0119 | 0 |

The fourth broad sale crossed the threshold. The probe was rejected and no order was queued. The decision survived a checkpoint restore. The test rejected a stale review, an unauthorized reviewer, an outstanding order and direct reopening. With a reference of 100, separate observations of 91, 90 and 89 produced normal, paused and paused. The exposure comparison uses reserve spot for both cases. The live risk panel uses the last execution in the current interval. The two scenarios have different trade sizes, so the exposure difference cannot be attributed solely to the pause.

Reproduce with `python -m pytest -q ai-engine/tests/test_breaker.py` from the repository root. Set `BREAKER_REPORT` to the desired JSON output path. Run `node --test backend/tests/breaker.test.js` for the metric and surveillance controls. The [contract regression](evidence/phase-13-regression.json) records the deployment revision, swap receipt and custody balances. The [browser settlement](evidence/phase-13-chain.json) identifies the local transaction checked by the auditor.
