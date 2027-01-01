# Phase 12 · Trading terminal and portfolio accounting

Open **AMM Floor → Charts** in the local simulator. Expand a fill to see its direction, order, delivery ID and fee. **Inspect node** opens that household with the matching fill expanded. Protected sessions restrict individual records to their owner. **Worked session** uses the [fixed inputs](../fixtures/market-session.json) independently of live balances.

![Terminal showing executed prices, simulated depth, an expanded household fill and the separate fee series](evidence/phase-12-terminal.png)

1. **Top left** shows the last execution, age and current half-hour totals. Empty intervals have no OHLC values. The header gives the snapshot clock, which can trail the streaming dashboard by one refresh.
2. **Top right** shows independent AMM quotes at each input size using the execution calculator. Spot is the indicative reserve ratio. Impact and fee are separate. These rows are neither standing orders nor fills.
3. **Highlighted row** shows which way energy moved. The stable payment moves in the opposite direction. The delivery ID identifies the simulated settlement.
4. **Bottom chart** shows the percentage fee in three-second buckets using tick timestamps. A fee change alone leaves the execution chart unchanged.

## Manual reconciliation

The [statement](evidence/phase-12-statement.json) contains two independent examples. The [market fills export](evidence/phase-12-fills.json) covers the first. The second has its own inputs under `basisExample`.

| Price in simulated USDC per kWh | kWh | Value |
|---:|---:|---:|
| 4 | 1 | 4 |
| 5 | 2 | 10 |
| 3 | 1 | 3 |
| 4 | 1 | 4 |
| 6 | 3 | 18 |
| **Total** | **8** | **39** |

The first and last executions give open 4 and close 6. The extremes give high 6 and low 3. Repeating the last delivery leaves all six figures unchanged.

| Household event | Cash | kWh | Remaining cost | Realized profit |
|---|---:|---:|---:|---:|
| Deposit 20 | 20 | 0 | 0 | 0 |
| Buy 2 at 3 | 14 | 2 | 6 | 0 |
| Buy 2 at 5 | 4 | 4 | 16 | 0 |
| Sell 1 at 6 | 10 | 3 | 12 | 2 |
| Withdraw 5 | 5 | 3 | 12 | 2 |

Average cost is 16 ÷ 4 = 4. The sale earns 6 − 4 = **2 realized**. Another household trades at 5, so the remaining inventory is worth 3 × 5 = 15, giving 15 − 12 = **3 unrealized**. Ending cash plus inventory value is 20. Subtracting net deposits of 15 leaves total profit of 5.

## Accounting and recovery

- Each run starts at midnight UTC on 1 January 2000. Step 1 is the first simulated half-hour. Replay reads confirmed ledger events through the selected step. The chart retains 500 timestamped intervals. Late fills rebuild the corresponding bucket in sequence order.
- The simulator trades one fungible instrument, `energy-1`. Each fill carries its delivery step. Position calculations isolate slots. A completed swap already moves inventory, so its delivery ID creates no second debit.
- Quantities use Wh and simulated micro-USDC. Gross inputs and actual outputs already reflect fees. Paid fees are itemized in the input asset. Disposed cost rounds down to whole micro-units, leaving any remainder for the final disposal.
- Lab households open with 100 kWh and 100 simulated USDC. The opening inventory has no recorded cost. Profits that depend on that cost remain unknown. A missing mark or a mark older than 60 simulated minutes suppresses unrealized results.
- Cash flows (`deposit`, `withdrawal`), collateral (`lock`, `release`), LP shares (`sharesIn`, `sharesOut`), transfers (`transferIn`, `transferOut`), `expiry` and `delivery` are supported both through `SimulatedMarket.post_movement` / `POST /terminal/posting` and inside `portfolio()`. Fills and ledger movements share a unified monotonic ledger `sequence` (and PostgreSQL `events.sequence` on replay), so same-timestamp events always execute in commit order rather than forcing movements ahead of fills. No LP valuation is inferred. Local chain settlement is separate. **Chain → Open confirmed receipt** displays the RPC receipt for an indexed swap.
- Each fill row in the simulator links to both **Inspect node** and **Show on grid** (`/overview?fill=...&node=...&side=...`), highlighting the actual household and transfer direction (`Pool → household` vs `Household → pool`).
- Each refresh rebuilds from the run ledger and checks the requested wallet against engine balances (including collateral and LP shares when present). Complete statement reconstruction across fills and same-timestamp movements is verified after PostgreSQL `pg_dump`/`pg_restore` in `backend/tests/portfolio.test.js`. A mismatch or outage leaves the last confirmed snapshot marked stale and hides quotes. With no prior snapshot the view reports unavailable. Full-history processing grows with run length.

## Verification

Run `node --test backend/tests/portfolio.test.js` for repeated notifications, rotation, late fills, candle 501, stale marks, fees and reconciliation. After building the frontend, run `node frontend/scripts/check-terminal.mjs` with Python and Chromium available through `PYTHON` and `CHROME_PATH`. Set `CAPTURE_TERMINAL=1` to refresh the screenshot and downloads. The protected browser check uses `LOCAL_CHAIN_MANIFEST` and `CHAIN_SWAP_HASH` to verify the [local swap](evidence/phase-12-chain.json).
