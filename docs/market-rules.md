# Market rules and simulated settlement states (Phase 4)

This document defines the local simulated AMM implemented in [market.py](../ai-engine/market.py) and mirrored for display in [market.mjs](../shared/market.mjs). Settlement in Phase 4 is strictly **in-memory simulation** (`settlementMode = "simulated"`), not on-chain execution.

## Precision, units and rounding convention

- `energy_wh`: integer watt-hours (`1 kWh = 1,000 Wh`). Initial pool reserve: `5,000,000 Wh`.
- `stable_minor`: integer micro-USDC (`1 USDC = 1,000,000 micro-USDC`). Initial pool reserve: `421,000,000 micro-USDC`.
- `fee_bps`: integer basis points in `[10, 500]` (`FEE_DENOMINATOR = 10,000`, corresponding to `0.10%` – `5.00%`).
- Single target formula (exact integer floor division in Python `int` and JS `BigInt`):

```text
fee_amount = floor(amount_in * fee_bps / 10_000)
net_in     = amount_in - fee_amount
amount_out = floor(reserve_out * net_in / (reserve_in + net_in))
```

- Reject trades where `amount_out <= 0` or `amount_out >= reserve_out`.
- Credit the **full** `amount_in` to `reserve_in` so retained fees stay in the pool and the invariant `energy_wh * stable_minor` never decreases across swaps.
- **Legacy discrepancy fixture ([quotes.json](../fixtures/quotes.json)):** At `5,000 kWh / 421 USDC` paying `10 USDC` at `134 bps`:
  - Legacy UI returned `0.840` (swapped reserves!).
  - Legacy Solidity (`k // (y + net_in)` on raw unscaled integers) returned `117` (rounded remaining reserve down and zeroed the fee).
  - Target Phase 4 integer rule returns **`114,490 Wh` (`114.490 kWh`)**.

## Order state transitions

| Transition | Guard | Effect |
|---|---|---|
| `requested` → `quoted` | Run active, positive integer amount, valid side and fee bounds | Record `quoteId`, `feeAmount`, `amountOut` and `expiresAtStep`. No assets move. |
| `quoted` → `accepted` | Valid `commandId`, matching `expectedRunId`, unexpired step/quote, sufficient funds/inventory, `amountOut >= minAmountOut` | Compute SHA-256 `termsDigest` and reserve order slot once. |
| `accepted` → `filled` | Single in-memory writer commits swap | Update pool reserves and the funded account once; create separate `deliveryObligation` record (`status = "obligated"`). |
| `expired` or `rejected` | Guard fails before execution | Leave reserves and accounts untouched; retain original decision for idempotent retry. |
| `unknown` | Confirmation interrupted (`simulate_unknown` hook in tests) | Freeze `commandId`; query `GET /swap/{commandId}` before retrying. |

Reusing a `commandId` with identical terms returns the original outcome. Reusing a `commandId` with different terms returns HTTP `409 Conflict`.

## Physical delivery vs market allocation

- Market trades allocate simulated `Wh` and `micro-USDC` and create separate delivery obligations. A trade **cannot** create physical generation.
- Household demand response in [dispatch.py](../ai-engine/dispatch.py) executes flexible surplus/deficit trades against `SimulatedMarket` using exact integer quotes, preserving essential load accounting.
- Offers round down to whole Wh. After-market shortage and spill estimate allocation assuming delivery. Physical outcomes remain separate and delivery is unconfirmed.
- Public swaps require the dedicated demo wallet (nodeId 15, initialized with 100 kWh and 100 simulated USDC), a server quote, its exact step, side, input, fee and reserve snapshot, and at least its minimum output. IDs beginning with disp- belong to internal household dispatch. Request a fresh quote after a confirmed rejection.
- Browser session storage retains a pending command before submission. On a lost reply, look up the original ID. Only an explicit check returning 404 can resubmit the exact request within that run. A changed run cannot recover an earlier result.
- Recent views are bounded. Orders, obligations and event keys consume memory for the life of the local simulation. The interruption hook precedes commit and requires explicit reconciliation before reset. The optional [durable profile](recovery.md) journals each posting and persists receipts in PostgreSQL. [Protected sessions](access-matrix.md) bind a household to its own account. The separate demo wallet remains available only in the open profile.
- A manual fill increments marketRevision on /market-state and updates the next policy input. Published ticks never change. Integrity failure disables trading while physics continues at the last trusted reserves.
