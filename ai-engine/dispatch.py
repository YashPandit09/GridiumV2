"""Fee-responsive household dispatch connecting physical truth to SimulatedMarket (Phase 4).

Exogenous generation and demand are frozen first by AegisGridPhysics.step().
Flexible surplus (spill) and flexible deficit (unserved) are then offered to
the local simulated AMM in reproducible ascending nodeId order against each
household's willingness-to-pay (WTP) or willingness-to-accept (WTA).
Essential load accounting is preserved separately and never altered by market trades.
"""
from market import ENERGY_SCALE, STABLE_SCALE, MarketError, SimulatedMarket, quote_swap

DEFAULT_FLEXIBLE_FRACTION = 0.30
DEFAULT_WTP_SCHEDULE = [85_000 + (i % 5) * 1_500 for i in range(15)]
DEFAULT_WTA_SCHEDULE = [83_800 - (i % 5) * 1_000 for i in range(15)]


def default_household_accounts(num_nodes: int = 15,
                               energy_wh: int = 100_000,
                               stable_minor: int = 100_000_000) -> dict[int, dict[str, int]]:
    return {i: {"energyWh": energy_wh, "stableMinor": stable_minor} for i in range(num_nodes)}


def clear_household_dispatch(
    truth: dict,
    market: SimulatedMarket,
    fee_bps: int,
    step: int,
    *,
    flexible_fraction: float = DEFAULT_FLEXIBLE_FRACTION,
    wtp_micro_per_kwh: list[int] | None = None,
    wta_micro_per_kwh: list[int] | None = None,
    max_trade_kwh: float = 2.0,
) -> dict:
    """Clear eligible household bids/offers against the simulated AMM at fee_bps."""
    if not market.available():
        flexible_fraction = 0.0
    if not 0.0 <= flexible_fraction <= 1.0:
        raise ValueError("flexible_fraction must be in [0, 1]")
    node_records = truth["nodes"]
    n = len(node_records)
    wtp_list = wtp_micro_per_kwh if wtp_micro_per_kwh is not None else [
        85_000 + (i % 5) * 1_500 for i in range(n)
    ]
    wta_list = wta_micro_per_kwh if wta_micro_per_kwh is not None else [
        83_800 - (i % 5) * 1_000 for i in range(n)
    ]

    decisions = []
    fills = []
    bought_wh = 0
    sold_wh = 0
    cost_minor = 0
    revenue_minor = 0
    total_essential_kwh = 0.0
    total_flexible_kwh = 0.0

    for rec in node_records:
        i = rec["nodeId"]
        req_kwh = rec["requested_load_kwh"]
        flex_cap_kwh = req_kwh * flexible_fraction
        essential_kwh = req_kwh - flex_cap_kwh
        total_essential_kwh += essential_kwh
        total_flexible_kwh += flex_cap_kwh

        if flexible_fraction == 0.0:
            decisions.append({
                "nodeId": i, "action": "skip", "reason": "inflexible_household",
                "feeBps": fee_bps, "amountIn": 0, "amountOut": 0,
            })
            continue

        # Flexible deficit -> consider buying from AMM pool.
        buy_kwh = min(rec["unserved_kwh"], flex_cap_kwh, max_trade_kwh)
        sell_kwh = min(rec["spill_kwh"], max_trade_kwh)
        if buy_kwh >= 0.01:
            # Estimate micro-USDC input needed at current spot + fee headroom.
            spot_micro = (market.stable_minor * ENERGY_SCALE) // market.energy_wh
            amt_in_minor = max(1, int(round(buy_kwh * spot_micro)))
            try:
                quote = quote_swap(
                    market.energy_wh, market.stable_minor, "stable_to_energy",
                    amt_in_minor, fee_bps, run_id=market.run_id, step=step,
                )
            except MarketError as exc:
                decisions.append({
                    "nodeId": i, "action": "skip", "side": "stable_to_energy",
                    "reason": str(exc), "feeBps": fee_bps,
                })
                continue

            eff_micro = round(quote["effectivePriceUsdcPerKwh"] * STABLE_SCALE)
            if amt_in_minor * ENERGY_SCALE <= wtp_list[i] * quote["amountOut"]:
                cmd_id = f"disp-{market.run_id[:8]}-s{step}-n{i}-buy"
                fill = market.execute_swap(
                    command_id=cmd_id,
                    expected_run_id=market.run_id,
                    side="stable_to_energy",
                    amount_in=amt_in_minor,
                    min_amount_out=quote["amountOut"],
                    fee_bps=fee_bps,
                    current_step=step,
                    step=step,
                    node_id=i,
                )
                if fill["status"] == "filled":
                    bought_wh += fill["amountOut"]
                    cost_minor += fill["amountIn"]
                    fills.append(fill)
                    decisions.append({
                        "nodeId": i, "action": "buy", "side": "stable_to_energy",
                        "commandId": cmd_id, "feeBps": fee_bps,
                        "effectiveMicroPerKwh": eff_micro, "wtpMicroPerKwh": wtp_list[i],
                        "amountIn": fill["amountIn"], "amountOut": fill["amountOut"],
                    })
                else:
                    decisions.append({
                        "nodeId": i, "action": "skip", "side": "stable_to_energy",
                        "reason": fill["reason"], "feeBps": fee_bps,
                    })
            else:
                decisions.append({
                    "nodeId": i, "action": "skip", "side": "stable_to_energy",
                    "reason": "price_above_wtp", "feeBps": fee_bps,
                    "effectiveMicroPerKwh": eff_micro, "wtpMicroPerKwh": wtp_list[i],
                })
        elif sell_kwh >= 0.01:
            amt_in_wh = int(sell_kwh * ENERGY_SCALE)
            try:
                quote = quote_swap(
                    market.energy_wh, market.stable_minor, "energy_to_stable",
                    amt_in_wh, fee_bps, run_id=market.run_id, step=step,
                )
            except MarketError as exc:
                decisions.append({
                    "nodeId": i, "action": "skip", "side": "energy_to_stable",
                    "reason": str(exc), "feeBps": fee_bps,
                })
                continue

            eff_micro = round(quote["effectivePriceUsdcPerKwh"] * STABLE_SCALE)
            if quote["amountOut"] * ENERGY_SCALE >= wta_list[i] * amt_in_wh:
                cmd_id = f"disp-{market.run_id[:8]}-s{step}-n{i}-sell"
                fill = market.execute_swap(
                    command_id=cmd_id,
                    expected_run_id=market.run_id,
                    side="energy_to_stable",
                    amount_in=amt_in_wh,
                    min_amount_out=quote["amountOut"],
                    fee_bps=fee_bps,
                    current_step=step,
                    step=step,
                    node_id=i,
                )
                if fill["status"] == "filled":
                    sold_wh += fill["amountIn"]
                    revenue_minor += fill["amountOut"]
                    fills.append(fill)
                    decisions.append({
                        "nodeId": i, "action": "sell", "side": "energy_to_stable",
                        "commandId": cmd_id, "feeBps": fee_bps,
                        "effectiveMicroPerKwh": eff_micro, "wtaMicroPerKwh": wta_list[i],
                        "amountIn": fill["amountIn"], "amountOut": fill["amountOut"],
                    })
                else:
                    decisions.append({
                        "nodeId": i, "action": "skip", "side": "energy_to_stable",
                        "reason": fill["reason"], "feeBps": fee_bps,
                    })
            else:
                decisions.append({
                    "nodeId": i, "action": "skip", "side": "energy_to_stable",
                    "reason": "price_below_wta", "feeBps": fee_bps,
                    "effectiveMicroPerKwh": eff_micro, "wtaMicroPerKwh": wta_list[i],
                })
        else:
            decisions.append({
                "nodeId": i, "action": "skip", "reason": "no_flexible_bid_or_offer",
                "feeBps": fee_bps, "amountIn": 0, "amountOut": 0,
            })

    market_bought_kwh = bought_wh / ENERGY_SCALE
    market_sold_kwh = sold_wh / ENERGY_SCALE
    unmet_after = max(0.0, truth["unserved_kwh"] - market_bought_kwh)
    spill_after = max(0.0, truth["spill_kwh"] - market_sold_kwh)

    return {
        "feeBps": fee_bps,
        "physicalUnservedKwh": truth["unserved_kwh"],
        "physicalSpillKwh": truth["spill_kwh"],
        "deliveryConfirmed": False,
        "essentialLoadKwh": total_essential_kwh,
        "flexibleLoadKwh": total_flexible_kwh,
        "marketBoughtWh": bought_wh,
        "marketSoldWh": sold_wh,
        "totalCostMinor": cost_minor,
        "totalRevenueMinor": revenue_minor,
        "unmetAfterMarketKwh": unmet_after,
        "spillAfterMarketKwh": spill_after,
        "fillsExecuted": len(fills),
        "fills": fills,
        "decisions": decisions,
    }
