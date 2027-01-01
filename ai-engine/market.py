"""Integer constant-product AMM market and in-memory simulated settlement ledger (Phase 4).

All quantities use exact integer base units:
  - energy_wh:    1 kWh = 1,000 Wh
  - stable_minor: 1 USDC = 1,000,000 micro-USDC
  - fee_bps:      basis points in [10, 500] (denominator 10,000)

Target rule (floor rounding once on fee and once on output; full input stays in pool):
  fee_amount = (amount_in * fee_bps) // 10_000
  net_in     = amount_in - fee_amount
  amount_out = (reserve_out * net_in) // (reserve_in + net_in)
"""
from collections import OrderedDict
from itertools import islice
import hashlib
import json
from uuid import uuid4
import breaker

ENERGY_SCALE = 1_000
STABLE_SCALE = 1_000_000
FEE_DENOMINATOR = 10_000
FEE_BPS_MIN = 10
FEE_BPS_MAX = 500

INITIAL_ENERGY_WH = 5_000 * ENERGY_SCALE
INITIAL_STABLE_MINOR = 421 * STABLE_SCALE
QUOTE_TTL_STEPS = 2

SIDES = ("stable_to_energy", "energy_to_stable")


class MarketError(ValueError):
    """Domain rejection carrying an HTTP-friendly status code."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _require_int(value, name: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise MarketError(f"{name} must be an integer >= {minimum}", 400)
    return value


def terms_digest(side: str, amount_in: int, min_amount_out: int, step: int,
                 node_id: int | None = None, quote_id: str | None = None) -> str:
    payload = json.dumps(
        {
            "side": side,
            "amountIn": amount_in,
            "minAmountOut": min_amount_out,
            "step": step,
            "nodeId": node_id,
            "quoteId": quote_id,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def quote_swap(
    energy_reserve_wh: int,
    stable_reserve_minor: int,
    side: str,
    amount_in: int,
    fee_bps: int,
    *,
    min_amount_out: int = 0,
    run_id: str = "sim",
    step: int = 0,
    ttl_steps: int = QUOTE_TTL_STEPS,
    quote_id: str | None = None,
) -> dict:
    """Compute a deterministic constant-product swap quote in integer base units."""
    x = _require_int(energy_reserve_wh, "energy_reserve_wh", minimum=1)
    y = _require_int(stable_reserve_minor, "stable_reserve_minor", minimum=1)
    amt_in = _require_int(amount_in, "amount_in", minimum=1)
    fee = _require_int(fee_bps, "fee_bps", minimum=FEE_BPS_MIN)
    if fee > FEE_BPS_MAX:
        raise MarketError(f"fee_bps must be in [{FEE_BPS_MIN}, {FEE_BPS_MAX}]", 400)
    min_out = _require_int(min_amount_out, "min_amount_out", minimum=0)
    if side not in SIDES:
        raise MarketError(f"side must be one of {SIDES}", 400)

    if side == "stable_to_energy":
        res_in, res_out = y, x
        in_unit, out_unit = "micro-USDC", "Wh"
    else:
        res_in, res_out = x, y
        in_unit, out_unit = "Wh", "micro-USDC"

    fee_amount = (amt_in * fee) // FEE_DENOMINATOR
    net_in = amt_in - fee_amount
    if net_in <= 0:
        raise MarketError("Input amount does not cover fee", 400)

    amount_out = (res_out * net_in) // (res_in + net_in)
    if amount_out <= 0:
        raise MarketError("Trade produces zero output", 400)
    if amount_out >= res_out:
        raise MarketError("Insufficient pool liquidity", 400)

    if side == "stable_to_energy":
        new_x = x - amount_out
        new_y = y + amt_in
        eff_price_micro_per_kwh = (amt_in * ENERGY_SCALE) / amount_out
    else:
        new_x = x + amt_in
        new_y = y - amount_out
        eff_price_micro_per_kwh = (amount_out * ENERGY_SCALE) / amt_in

    spot_before = (y * ENERGY_SCALE) / (x * STABLE_SCALE)
    spot_after = (new_y * ENERGY_SCALE) / (new_x * STABLE_SCALE)
    impact_bps = (net_in * FEE_DENOMINATOR) // (res_in + net_in)

    return {
        "quoteId": quote_id or f"q-{uuid4().hex[:12]}",
        "runId": run_id,
        "status": "quoted",
        "side": side,
        "amountIn": amt_in,
        "inUnit": in_unit,
        "feeBps": fee,
        "feeAmount": fee_amount,
        "netAmountIn": net_in,
        "amountOut": amount_out,
        "outUnit": out_unit,
        "minAmountOut": min_out,
        "energyReserveWh": x,
        "stableReserveMinor": y,
        "newEnergyReserveWh": new_x,
        "newStableReserveMinor": new_y,
        "spotPriceBefore": round(spot_before, 6),
        "spotPriceAfter": round(spot_after, 6),
        "effectivePriceUsdcPerKwh": round(eff_price_micro_per_kwh / STABLE_SCALE, 6),
        "priceImpactBps": impact_bps,
        "step": step,
        "expiresAtStep": step + max(1, ttl_steps),
        "units": {"energy": "Wh", "stable": "micro-USDC", "fee": "bps"},
        "settlementMode": "simulated",
    }


def legacy_solidity_stable_to_energy(energy_res: int, stable_res: int, stable_in: int, fee_bps: int) -> int:
    """Reproduce the inherited Solidity expression (rounds remaining reserve down)."""
    fee = (stable_in * fee_bps) // FEE_DENOMINATOR
    net_in = stable_in - fee
    k = energy_res * stable_res
    new_stable = stable_res + net_in
    new_energy = k // new_stable
    return energy_res - new_energy


class SimulatedMarket:
    """Single-writer in-memory AMM ledger with explicit order state transitions."""

    def __init__(
        self,
        run_id: str = "sim",
        energy_wh: int = INITIAL_ENERGY_WH,
        stable_minor: int = INITIAL_STABLE_MINOR,
        max_history: int = 512,
        initial_accounts: dict[int, dict[str, int]] | None = None,
    ):
        self.reset(run_id=run_id, energy_wh=energy_wh, stable_minor=stable_minor,
                   initial_accounts=initial_accounts)
        self.max_history = max_history

    def reset(
        self,
        run_id: str = "sim",
        energy_wh: int = INITIAL_ENERGY_WH,
        stable_minor: int = INITIAL_STABLE_MINOR,
        initial_accounts: dict[int, dict[str, int]] | None = None,
    ):
        if getattr(self, "pending", None):
            raise MarketError("Reconcile unknown orders before reset", 409)
        self.policy = breaker.initial()
        self.pending = set()
        self.halted = False
        self.run_id = run_id
        self.energy_wh = _require_int(energy_wh, "energy_wh", minimum=1)
        self.stable_minor = _require_int(stable_minor, "stable_minor", minimum=1)
        self.initial_k = self.energy_wh * self.stable_minor
        self.orders: OrderedDict[str, dict] = OrderedDict()
        self.quotes: OrderedDict[str, dict] = OrderedDict()
        self.fills: list[dict] = []
        self.deliveries: list[dict] = []
        self.postings: list[dict] = []
        self._ledger_seq = 0
        self.accounts: dict[int, dict[str, int]] = (
            {int(k): {"energyWh": int(v["energyWh"]), "stableMinor": int(v["stableMinor"])}
             for k, v in initial_accounts.items()}
            if initial_accounts is not None
            else {}
        )
        self.collateral: dict[int, int] = {int(k): int(v.get("collateralMinor", 0)) for k, v in (initial_accounts or {}).items()}
        self.lp_shares: dict[int, int] = {int(k): int(v.get("shares", 0)) for k, v in (initial_accounts or {}).items()}
        self.external_energy_wh = 0
        self.external_stable_minor = 0
        self.initial_totals = self.asset_totals()
        self.fee_revenue_energy_wh = 0
        self.fee_revenue_stable_minor = 0

    def _next_seq(self) -> int:
        self._ledger_seq += 1
        return self._ledger_seq

    def asset_totals(self):
        return (self.energy_wh + sum(a["energyWh"] for a in self.accounts.values()) - getattr(self, "external_energy_wh", 0),
                self.stable_minor + sum(a["stableMinor"] for a in self.accounts.values())
                + sum(getattr(self, "collateral", {}).values()) - getattr(self, "external_stable_minor", 0))

    def post_movement(self, *, node_id: int, kind: str, amount: int, step: int,
                      posting_id: str | None = None, cost_minor: int | None = None,
                      slot: str = "energy-1", time_ms: int | None = None,
                      current_step: int | None = None) -> dict:
        """Apply a non-swap ledger movement with a unified monotonic ledger sequence."""
        if not self.available():
            raise MarketError("Read-only ledger", 503)
        if type(node_id) is not int or node_id not in self.accounts:
            raise MarketError("Funded account required", 422)
        amt = _require_int(amount, "amount", minimum=1)
        req_step = _require_int(step, "step", minimum=1)
        if current_step is not None and req_step > current_step:
            raise MarketError("Future step", 422)
        pid = posting_id or f"pst-{self.run_id[:8]}-{len(self.postings) + 1}"
        prior = next((p for p in self.postings if p["postingId"] == pid), None)
        if prior is not None:
            if (prior["nodeId"] != node_id or prior["kind"] != kind or prior["amount"] != amt
                    or prior["step"] != req_step or prior.get("costMinor") != cost_minor):
                raise MarketError("Posting ID conflict", 409)
            return prior
        # Match breaker policy across all ledger mutations. Completed collateral release stays available.
        if kind != "release" and breaker.blocked(self.policy, node_id):
            raise MarketError("Trading restricted", 422)
        acct = self.accounts[node_id]
        extra = {}
        if kind == "deposit":
            acct["stableMinor"] += amt
            self.external_stable_minor += amt
        elif kind == "withdrawal":
            if acct["stableMinor"] < amt:
                raise MarketError("Insufficient stable balance", 422)
            acct["stableMinor"] -= amt
            self.external_stable_minor -= amt
        elif kind == "lock":
            if acct["stableMinor"] < amt:
                raise MarketError("Insufficient stable balance", 422)
            acct["stableMinor"] -= amt
            self.collateral[node_id] = self.collateral.get(node_id, 0) + amt
        elif kind == "release":
            if self.collateral.get(node_id, 0) < amt:
                raise MarketError("Insufficient collateral", 422)
            self.collateral[node_id] -= amt
            acct["stableMinor"] += amt
        elif kind == "sharesIn":
            before = sum(self.lp_shares.values())
            self.lp_shares[node_id] = self.lp_shares.get(node_id, 0) + amt
            extra = {"beforeShares": before, "afterShares": before + amt}
        elif kind == "sharesOut":
            if self.lp_shares.get(node_id, 0) < amt:
                raise MarketError("Insufficient LP shares", 422)
            before = sum(self.lp_shares.values())
            self.lp_shares[node_id] -= amt
            extra = {"beforeShares": before, "afterShares": before - amt}
        elif kind == "transferIn":
            if cost_minor is not None:
                _require_int(cost_minor, "costMinor", minimum=0)
            acct["energyWh"] += amt
            self.external_energy_wh += amt
        elif kind in ("transferOut", "expiry", "delivery"):
            if acct["energyWh"] < amt:
                raise MarketError("Insufficient energy inventory", 422)
            acct["energyWh"] -= amt
            self.external_energy_wh -= amt
        else:
            raise MarketError(f"Unknown posting kind: {kind}", 400)
        record = {
            "postingId": pid,
            "runId": self.run_id,
            "nodeId": node_id,
            "slot": slot,
            "kind": kind,
            "amount": amt,
            "step": req_step,
            "sequence": self._next_seq(),
            **extra,
            **({"costMinor": cost_minor} if cost_minor is not None else {}),
            **({"time": time_ms} if time_ms is not None else {}),
        }
        self.postings.append(record)
        return record

    def available(self):
        if (self.halted or type(self.energy_wh) is not int or type(self.stable_minor) is not int
                or self.k < self.initial_k or self.asset_totals() != self.initial_totals
                or min(self.energy_wh, self.stable_minor) <= 0
                or any(type(x) is not int or x < 0 for a in self.accounts.values() for x in a.values())):
            self.halted = True
        return not self.halted

    def reconcile(self, command_id):
        # In this synchronous lab the interruption hook precedes commit. No
        # writer can still be running when this separate operation executes.
        record = self.orders.get(command_id)
        if record is None:
            raise MarketError("Order not found", 404)
        if command_id in self.pending:
            record = dict(record, status="rejected", reason="Reconciled before commit")
            self.orders[command_id] = record
            self.pending.remove(command_id)
        return record

    @property
    def spot_price(self) -> float:
        return round((self.stable_minor * ENERGY_SCALE) / (self.energy_wh * STABLE_SCALE), 6)

    @property
    def k(self) -> int:
        return self.energy_wh * self.stable_minor

    def create_quote(
        self,
        side: str,
        amount_in: int,
        fee_bps: int,
        *,
        step: int,
        min_amount_out: int = 0,
    ) -> dict:
        if not self.available():
            raise MarketError("Read-only ledger", 503)
        quote = quote_swap(
            self.energy_wh,
            self.stable_minor,
            side,
            amount_in,
            fee_bps,
            min_amount_out=min_amount_out,
            run_id=self.run_id,
            step=step,
        )
        self.quotes[quote["quoteId"]] = quote.copy()
        if len(self.quotes) > self.max_history:
            self.quotes.popitem(last=False)
        return quote

    def get_order(self, command_id: str) -> dict | None:
        return self.orders.get(command_id)

    def _record_order(self, command_id: str, record: dict) -> dict:
        self.orders[command_id] = record
        if record["status"] == "unknown":
            self.pending.add(command_id)
        return record

    def execute_swap(
        self,
        *,
        command_id: str,
        expected_run_id: str,
        side: str,
        amount_in: int,
        min_amount_out: int,
        fee_bps: int,
        current_step: int,
        step: int,
        node_id: int | None = None,
        quote_id: str | None = None,
        simulate_unknown: bool = False,
        reconcile_only: bool = False,
    ) -> dict:
        """Execute a serialized swap with idempotent command IDs and balance checks."""
        if not command_id or not isinstance(command_id, str) or len(command_id) > 80:
            raise MarketError("Invalid commandId", 400)
        if expected_run_id != self.run_id:
            raise MarketError("Run changed, refresh the feed", 409)
        if side not in SIDES:
            raise MarketError(f"side must be one of {SIDES}", 400)

        amt_in = _require_int(amount_in, "amountIn", minimum=1)
        min_out = _require_int(min_amount_out, "minAmountOut", minimum=0)
        req_step = _require_int(step, "step", minimum=0)
        digest = terms_digest(side, amt_in, min_out, req_step, node_id=node_id, quote_id=quote_id)

        prior = self.orders.get(command_id)
        if prior is not None:
            if prior["termsDigest"] != digest:
                raise MarketError("Command ID conflict: different order terms", 409)
            return prior

        def reject(reason: str, status: str = "rejected") -> dict:
            rec = {
                "commandId": command_id,
                "runId": self.run_id,
                "termsDigest": digest,
                "status": status,
                "reason": reason,
                "side": side,
                "amountIn": amt_in,
                "minAmountOut": min_out,
                "step": req_step,
                "nodeId": node_id,
                "quoteId": quote_id,
                "feeBps": fee_bps,
                "settlementMode": "simulated",
                "energyReserveWh": self.energy_wh,
                "stableReserveMinor": self.stable_minor,
            }
            return self._record_order(command_id, rec)

        if reconcile_only:
            return reject("No committed receipt. Command closed during reconciliation")
        if breaker.blocked(self.policy, node_id):
            return reject("Trading restricted")
        if not self.available():
            return reject("Read-only ledger")
        if req_step > current_step:
            return reject("Future step")
        if quote_id is not None:
            q_ref = self.quotes.get(quote_id)
            if q_ref is None:
                return reject("Unknown quote ID", status="rejected")
            if q_ref["runId"] != self.run_id or q_ref["side"] != side or q_ref["amountIn"] != amt_in:
                return reject("Quote does not match order terms", status="rejected")
            if current_step > q_ref["expiresAtStep"]:
                return reject("Quote expired", status="expired")
            if (q_ref["step"] != req_step or q_ref["feeBps"] != fee_bps
                    or min_out < q_ref["minAmountOut"]
                    or q_ref["energyReserveWh"] != self.energy_wh
                    or q_ref["stableReserveMinor"] != self.stable_minor):
                return reject("Quote terms changed, request a new quote")
        elif current_step - req_step > QUOTE_TTL_STEPS:
            return reject("Order step expired", status="expired")

        # Validate household inventory / funds when an account is tracked.
        acct = self.accounts.get(node_id) if node_id is not None else None
        if acct is None or type(node_id) is not int:
            return reject("Funded account required")
        if acct is not None:
            if side == "stable_to_energy" and acct["stableMinor"] < amt_in:
                return reject("Insufficient stable balance", status="rejected")
            if side == "energy_to_stable" and acct["energyWh"] < amt_in:
                return reject("Insufficient energy inventory", status="rejected")

        try:
            quote = quote_swap(
                self.energy_wh,
                self.stable_minor,
                side,
                amt_in,
                fee_bps,
                min_amount_out=min_out,
                run_id=self.run_id,
                step=current_step,
                quote_id=quote_id,
            )
        except MarketError as exc:
            return reject(str(exc), status="rejected")

        if quote["amountOut"] < min_out:
            return reject(
                f"Slippage exceeded: output {quote['amountOut']} < minAmountOut {min_out}",
                status="rejected",
            )

        if quote_id is not None:
            quote["expiresAtStep"] = q_ref["expiresAtStep"]
        if simulate_unknown:
            return reject("Confirmation interrupted; reconcile before retrying", status="unknown")

        # Commit both sides atomically (single in-memory writer) and keep delivery separate.
        before = self.energy_wh, self.stable_minor
        self.energy_wh = quote["newEnergyReserveWh"]
        self.stable_minor = quote["newStableReserveMinor"]
        if side == "stable_to_energy":
            self.fee_revenue_stable_minor += quote["feeAmount"]
            if acct is not None:
                acct["stableMinor"] -= amt_in
                acct["energyWh"] += quote["amountOut"]
        else:
            self.fee_revenue_energy_wh += quote["feeAmount"]
            if acct is not None:
                acct["energyWh"] -= amt_in
                acct["stableMinor"] += quote["amountOut"]

        delivery_id = f"dlv-{self.run_id[:8]}-{len(self.deliveries) + 1}"
        delivery = {
            "deliveryId": delivery_id,
            "commandId": command_id,
            "runId": self.run_id,
            "nodeId": node_id,
            "side": side,
            "energyWh": quote["amountOut"] if side == "stable_to_energy" else amt_in,
            "step": current_step,
            "status": "obligated",
        }
        self.deliveries.append(delivery)

        fill = {
            **quote,
            "commandId": command_id,
            "termsDigest": digest,
            "status": "filled",
            "nodeId": node_id,
            "deliveryId": delivery_id,
            "kAfter": self.k,
            "step": current_step,
            "sequence": self._next_seq(),
        }
        if quote_id is not None:
            fill["quotedOut"] = q_ref["amountOut"]
        self.fills.append(fill)
        if breaker.observe(self.policy, fill, *before):
            self.quotes.clear()

        return self._record_order(command_id, fill)

    def ledger_snapshot(self, limit: int = 50) -> dict:
        recent = list(islice(reversed(self.orders.values()), max(1, min(limit, self.max_history))))
        return {
            "runId": self.run_id,
            "settlementMode": "simulated",
            "energyReserveWh": self.energy_wh,
            "stableReserveMinor": self.stable_minor,
            "spotPrice": self.spot_price if self.available() else None,
            "demoWallet": self.accounts.get(15),
            "k": self.k,
            "feeRevenueEnergyWh": self.fee_revenue_energy_wh,
            "feeRevenueStableMinor": self.fee_revenue_stable_minor,
            "fillCount": len(self.fills),
            "readOnly": not self.available(),
            "pendingCount": len(self.pending),
            "orders": recent,
            "deliveries": self.deliveries[-max(1, min(limit, self.max_history)):][::-1],
        }
