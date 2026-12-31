"""Seeded physical microgrid model with bus-side energy accounting (v3.1).

Bus-side conservation per household and neighborhood (line_loss_kwh = 0.0 by default):
  generation_kwh + imported_kwh + discharge_kwh
    = served_load_kwh + exported_kwh + charge_kwh + spill_kwh (+ line_loss_kwh)

Battery state update (conversion loss counted once):
  new_stored_kwh = old_stored_kwh + charge_kwh * eta_charge - discharge_kwh / eta_discharge
"""
import math

import numpy as np

PHYSICS_VERSION = "3.1"
BALANCE_TOLERANCE_KWH = 1e-6


def _validate_permissions(neighbor, grid_import, grid_export):
    if any(type(flag) is not bool for flag in (neighbor, grid_import, grid_export)):
        raise ValueError("Dispatch permissions must be booleans")


def settle_interval(
    gen_kw,
    load_kw,
    stored_kwh,
    capacity_kwh,
    *,
    interval_hours: float = 0.5,
    eta_charge: float = 0.9,
    eta_discharge: float = 0.9,
    max_charge_kw: float = 5.0,
    max_discharge_kw: float = 5.0,
    min_soc_pct: float = 0.0,
    max_soc_pct: float = 100.0,
    allow_neighbor_trade: bool = True,
    allow_grid_import: bool = False,
    allow_grid_export: bool = False,
    line_loss_kwh: float = 0.0,
):
    """Settle one interval across N households using unrounded kWh accounting."""
    _validate_permissions(allow_neighbor_trade, allow_grid_import, allow_grid_export)
    n = len(gen_kw)
    if not (len(load_kw) == len(stored_kwh) == len(capacity_kwh) == n):
        raise ValueError("All household arrays must have the same length")
    if not n:
        raise ValueError("At least one household is required")
    if line_loss_kwh != 0:
        raise ValueError("This model only supports lossless neighbor transfers")
    for value in (interval_hours, max_charge_kw, max_discharge_kw, *gen_kw, *load_kw,
                  *stored_kwh, *capacity_kwh):
        if not math.isfinite(value) or value < 0:
            raise ValueError("Expected finite nonnegative physical inputs")
    if interval_hours <= 0:
        raise ValueError("interval_hours must be positive")
    if not (0.0 < eta_charge <= 1.0 and 0.0 < eta_discharge <= 1.0):
        raise ValueError("Efficiencies must be in (0, 1]")
    if max_charge_kw < 0 or max_discharge_kw < 0:
        raise ValueError("Charge/discharge rate limits must be non-negative")
    if not (0.0 <= min_soc_pct <= max_soc_pct <= 100.0):
        raise ValueError("SoC bounds must satisfy 0 <= min <= max <= 100")

    dt = float(interval_hours)
    rate_charge_cap = float(max_charge_kw) * dt
    rate_discharge_cap = float(max_discharge_kw) * dt

    gen_kwh = [max(0.0, float(g)) * dt for g in gen_kw]
    req_kwh = [max(0.0, float(ld)) * dt for ld in load_kw]
    old_stored = [float(s) for s in stored_kwh]
    caps = [float(c) for c in capacity_kwh]

    charge_kwh = [0.0] * n
    discharge_kwh = [0.0] * n
    charge_loss_kwh = [0.0] * n
    discharge_loss_kwh = [0.0] * n
    new_stored = [0.0] * n
    avail_export = [0.0] * n
    rem_deficit = [0.0] * n

    for i in range(n):
        min_kwh = caps[i] * (min_soc_pct / 100.0)
        max_kwh = caps[i] * (max_soc_pct / 100.0)
        if not min_kwh <= old_stored[i] <= max_kwh:
            raise ValueError(f"Storage outside configured limits for household {i}")
        self_served = min(gen_kwh[i], req_kwh[i])
        surplus = gen_kwh[i] - self_served
        deficit = req_kwh[i] - self_served
        cur = old_stored[i]

        if surplus > 0.0:
            room_kwh = max(0.0, max_kwh - cur)
            max_bus_in = room_kwh / eta_charge
            c_in = min(surplus, rate_charge_cap, max_bus_in)
            stored_delta = c_in * eta_charge
            charge_kwh[i] = c_in
            charge_loss_kwh[i] = c_in - stored_delta
            new_stored[i] = min(max_kwh, max(min_kwh, cur + stored_delta))
            avail_export[i] = surplus - c_in
        elif deficit > 0.0:
            avail_stored = max(0.0, cur - min_kwh)
            max_bus_out = avail_stored * eta_discharge
            d_out = min(deficit, rate_discharge_cap, max_bus_out)
            storage_draw = d_out / eta_discharge
            discharge_kwh[i] = d_out
            discharge_loss_kwh[i] = storage_draw - d_out
            new_stored[i] = min(max_kwh, max(min_kwh, cur - storage_draw))
            rem_deficit[i] = deficit - d_out
        else:
            new_stored[i] = cur

    internal_export = [0.0] * n
    internal_import = [0.0] * n
    internal_deliveries = []
    if allow_neighbor_trade:
        for i in range(n):
            if avail_export[i] <= 0.0:
                continue
            for j in range(n):
                if i == j or rem_deficit[j] <= 0.0:
                    continue
                transfer = min(avail_export[i], rem_deficit[j])
                if transfer > 0.0:
                    internal_export[i] += transfer
                    internal_import[j] += transfer
                    avail_export[i] -= transfer
                    rem_deficit[j] -= transfer
                    internal_deliveries.append({
                        "fromNode": i,
                        "toNode": j,
                        "energyKwh": transfer,
                    })
                if avail_export[i] <= 0.0:
                    break

    ext_export = [0.0] * n
    ext_import = [0.0] * n
    spill_kwh = [0.0] * n
    unserved_kwh = [0.0] * n
    served_kwh = [0.0] * n
    node_records = []
    max_node_err = 0.0
    max_bat_err = 0.0

    for i in range(n):
        if allow_grid_export:
            ext_export[i] = avail_export[i]
        else:
            spill_kwh[i] = avail_export[i]
        if allow_grid_import:
            ext_import[i] = rem_deficit[i]
        else:
            unserved_kwh[i] = rem_deficit[i]
        served_kwh[i] = req_kwh[i] - unserved_kwh[i]

        imported = internal_import[i] + ext_import[i]
        exported = internal_export[i] + ext_export[i]
        lhs = gen_kwh[i] + imported + discharge_kwh[i]
        rhs = served_kwh[i] + exported + charge_kwh[i] + spill_kwh[i]
        bal_err = lhs - rhs
        expected_stored = old_stored[i] + charge_kwh[i] * eta_charge - discharge_kwh[i] / eta_discharge
        bat_err = new_stored[i] - expected_stored
        max_node_err = max(max_node_err, abs(bal_err))
        max_bat_err = max(max_bat_err, abs(bat_err))
        soc_pct = (new_stored[i] / caps[i] * 100.0) if caps[i] > 0.0 else 0.0

        node_records.append({
            "nodeId": i,
            "generation_kwh": gen_kwh[i],
            "requested_load_kwh": req_kwh[i],
            "served_load_kwh": served_kwh[i],
            "unserved_kwh": unserved_kwh[i],
            "old_stored_kwh": old_stored[i],
            "new_stored_kwh": new_stored[i],
            "soc_pct": soc_pct,
            "charge_kwh": charge_kwh[i],
            "discharge_kwh": discharge_kwh[i],
            "charge_loss_kwh": charge_loss_kwh[i],
            "discharge_loss_kwh": discharge_loss_kwh[i],
            "internal_import_kwh": internal_import[i],
            "internal_export_kwh": internal_export[i],
            "ext_import_kwh": ext_import[i],
            "ext_export_kwh": ext_export[i],
            "imported_kwh": imported,
            "exported_kwh": exported,
            "spill_kwh": spill_kwh[i],
            "balance_error_kwh": bal_err,
            "battery_error_kwh": bat_err,
        })

    total_gen_kwh = sum(gen_kwh)
    total_req_kwh = sum(req_kwh)
    total_served_kwh = sum(served_kwh)
    total_unserved_kwh = sum(unserved_kwh)
    total_charge_kwh = sum(charge_kwh)
    total_discharge_kwh = sum(discharge_kwh)
    total_charge_loss_kwh = sum(charge_loss_kwh)
    total_discharge_loss_kwh = sum(discharge_loss_kwh)
    total_spill_kwh = sum(spill_kwh)
    total_ext_import_kwh = sum(ext_import)
    total_ext_export_kwh = sum(ext_export)
    total_internal_trade_kwh = sum(internal_export)
    agg_lhs = total_gen_kwh + total_ext_import_kwh + total_discharge_kwh
    agg_rhs = total_served_kwh + total_ext_export_kwh + total_charge_kwh + total_spill_kwh + line_loss_kwh
    agg_err = agg_lhs - agg_rhs
    if not math.isfinite(agg_err) or max(abs(agg_err), max_node_err, max_bat_err) > BALANCE_TOLERANCE_KWH:
        raise ArithmeticError("Interval failed the unrounded energy balance check")

    return {
        "physicsVersion": PHYSICS_VERSION,
        "intervalHours": dt,
        "etaCharge": eta_charge,
        "etaDischarge": eta_discharge,
        "generation_kwh": total_gen_kwh,
        "requested_load_kwh": total_req_kwh,
        "served_load_kwh": total_served_kwh,
        "unserved_kwh": total_unserved_kwh,
        "charge_kwh": total_charge_kwh,
        "discharge_kwh": total_discharge_kwh,
        "charge_loss_kwh": total_charge_loss_kwh,
        "discharge_loss_kwh": total_discharge_loss_kwh,
        "spill_kwh": total_spill_kwh,
        "imported_ext_kwh": total_ext_import_kwh,
        "exported_ext_kwh": total_ext_export_kwh,
        "internal_trade_kwh": total_internal_trade_kwh,
        "line_loss_kwh": float(line_loss_kwh),
        "balance_error_kwh": agg_err,
        "max_node_balance_error_kwh": max_node_err,
        "max_battery_error_kwh": max_bat_err,
        "internal_deliveries": internal_deliveries,
        "nodes": node_records,
    }


class AegisGridPhysics:
    """Seeded simulation of a 15-household microgrid daily energy cycle.

    Uses independent NumPy RNG streams for household specs, solar noise,
    load noise, and chaos/event sampling so interventions never perturb
    unrelated exogenous streams.
    """

    def __init__(
        self,
        num_nodes=15,
        battery_capacity_kwh=13.5,
        *,
        seed=None,
        interval_hours=0.5,
        eta_charge=0.9,
        eta_discharge=0.9,
        max_charge_kw=5.0,
        max_discharge_kw=5.0,
        min_soc_pct=0.0,
        max_soc_pct=100.0,
        initial_soc_pct=50.0,
        allow_neighbor_trade=True,
        allow_grid_import=False,
        allow_grid_export=False,
        noise_std=0.2,
        external_profile: list[tuple[float, float]] | None = None,
    ):
        if not isinstance(num_nodes, int) or num_nodes < 1:
            raise ValueError("A positive integer node count is required")
        if not (0 <= min_soc_pct <= initial_soc_pct <= max_soc_pct <= 100):
            raise ValueError("Initial charge outside configured limits")
        if not math.isfinite(noise_std) or noise_std < 0:
            raise ValueError("Invalid noise scale")
        if not math.isfinite(battery_capacity_kwh) or battery_capacity_kwh < 0:
            raise ValueError("Invalid battery capacity")
        _validate_permissions(allow_neighbor_trade, allow_grid_import, allow_grid_export)
        self.num_nodes = num_nodes
        self.seed = seed
        self.interval_hours = float(interval_hours)
        self.eta_charge = float(eta_charge)
        self.eta_discharge = float(eta_discharge)
        self.max_charge_kw = float(max_charge_kw)
        self.max_discharge_kw = float(max_discharge_kw)
        self.min_soc_pct = float(min_soc_pct)
        self.max_soc_pct = float(max_soc_pct)
        self.initial_soc_pct = float(initial_soc_pct)
        self.allow_neighbor_trade = bool(allow_neighbor_trade)
        self.allow_grid_import = bool(allow_grid_import)
        self.allow_grid_export = bool(allow_grid_export)
        self.noise_std = float(noise_std)
        self.external_profile = list(external_profile) if external_profile is not None else None

        ss = np.random.SeedSequence(seed)
        h_seed, s_seed, l_seed, e_seed = ss.spawn(4)
        self._household_rng = np.random.default_rng(h_seed)
        self._solar_rng = np.random.default_rng(s_seed)
        self._load_rng = np.random.default_rng(l_seed)
        self._event_rng = np.random.default_rng(e_seed)

        self.nodes = [{
            "id": f"0xNode_{i}",
            "base_load": float(self._household_rng.uniform(1.0, 2.5)),
            "solar_capacity": float(self._household_rng.uniform(4.0, 8.0)),
            "battery_soc": round(self.initial_soc_pct, 2),
            "battery_capacity": float(battery_capacity_kwh),
        } for i in range(num_nodes)]
        self._stored_kwh = [
            float(battery_capacity_kwh) * (self.initial_soc_pct / 100.0)
            for _ in range(num_nodes)
        ]

        self.current_hour = 0.0
        self.step_index = 0

        # Chaos flags (modifiable between steps)
        self._chaos_cloud = False        # cloud cover -> solar -40%
        self._chaos_peak = False         # peak demand -> load +60%
        self._chaos_malicious = None     # index of node under-reporting generation
        self._slashed_nodes: set[int] = set()
        self.reported_override: dict[int, float] = {}
        self.last_truth: dict | None = None

    # ── Solar & Load Models ──────────────────────────────────────────
    def get_solar_yield(self, hour, capacity):
        """Simulates daylight generation between 06:00 and 18:00; strictly 0 at night."""
        if 6.0 < hour < 18.0:
            base = capacity * math.sin(math.pi * (hour - 6.0) / 12.0)
            if self._chaos_cloud:
                base *= 0.60
            return base
        return 0.0

    def get_duck_curve_load(self, hour, base_load):
        """Simulates morning routine and evening peak household demand."""
        morning_peak = 1.5 * math.exp(-0.5 * ((hour - 8.0) / 1.5) ** 2)
        evening_peak = 3.0 * math.exp(-0.5 * ((hour - 19.0) / 2.0) ** 2)
        load = base_load + morning_peak + evening_peak
        if self._chaos_peak:
            load *= 1.60
        return load

    # ── Chaos Injection API ─────────────────────────────────────────
    def inject_chaos(self, chaos_type: str):
        """Modify active scenario flags using the isolated event RNG stream."""
        if chaos_type == "cloud_cover":
            self._chaos_cloud = True
        elif chaos_type == "peak_demand":
            self._chaos_peak = True
        elif chaos_type == "malicious_actor":
            self._chaos_malicious = int(self._event_rng.integers(0, self.num_nodes))
        elif chaos_type == "delivery_fail":
            victim = int(self._event_rng.integers(0, self.num_nodes))
            self._slashed_nodes.add(victim)
        else:
            raise ValueError(f"Unknown event {chaos_type}")

    def reset_chaos(self):
        self._chaos_cloud = False
        self._chaos_peak = False
        self._chaos_malicious = None
        self._slashed_nodes.clear()
        self.reported_override.clear()

    def set_reported_generation(self, node_idx: int, reported_kw: float | None):
        """Override a node's reported reading without changing physical generation."""
        if not 0 <= node_idx < self.num_nodes:
            raise IndexError(f"node_idx {node_idx} out of range")
        if reported_kw is None:
            self.reported_override.pop(node_idx, None)
        else:
            if not math.isfinite(reported_kw) or reported_kw < 0:
                raise ValueError("Invalid meter reading")
            self.reported_override[node_idx] = float(reported_kw)

    def _compute_reward(self, grid_imbalance, total_gen, swap_fee):
        balance_norm = max(0.0, 1.0 - abs(grid_imbalance) / max(total_gen, 1.0))
        waste = max(0.0, grid_imbalance) / max(total_gen, 1.0)
        price_vol = abs(swap_fee - 1.34) / 4.9
        return round(0.6 * balance_norm - 0.2 * waste - 0.2 * price_vol, 4)

    def _base_solar_load(self, hour, node_idx, node):
        if self.external_profile is not None:
            row_idx = min(self.step_index, len(self.external_profile) - 1)
            ext_solar, ext_load = self.external_profile[row_idx]
            solar = max(0.0, float(ext_solar)) * (node["solar_capacity"] / 6.0)
            load = max(0.0, float(ext_load)) * (node["base_load"] / 1.75)
            if self._chaos_cloud:
                solar *= 0.60
            if self._chaos_peak:
                load *= 1.60
            return solar, load
        return self.get_solar_yield(hour, node["solar_capacity"]), self.get_duck_curve_load(hour, node["base_load"])

    def observe(self, swap_fee: float = 0.0134, energy_reserve: float = 5000.0,
                stable_reserve: float = 421.0):
        """Return initial state at current_hour without advancing time, batteries, or RNG."""
        hour = self.current_hour
        reported_gen_total = 0.0
        load_total = 0.0
        nodes = []
        for i, node in enumerate(self.nodes):
            raw_solar, raw_load = self._base_solar_load(hour, i, node)
            true_gen = max(0.0, raw_solar)
            true_load = max(0.0, raw_load)
            reported_gen = true_gen * 0.1 if i == self._chaos_malicious else true_gen
            if i in self.reported_override:
                reported_gen = self.reported_override[i]
            soc_pct = (self._stored_kwh[i] / node["battery_capacity"] * 100.0) if node["battery_capacity"] > 0 else 0.0
            snapshot = {
                **node,
                "current_gen": round(reported_gen, 2),
                "current_load": round(true_load, 2),
                "battery_soc": round(soc_pct, 2),
            }
            nodes.append(snapshot)
            reported_gen_total += snapshot["current_gen"]
            load_total += snapshot["current_load"]

        generation = round(reported_gen_total, 2)
        grid_load = round(load_total, 2)
        grid_imbalance = round(generation - grid_load, 2)
        price = round(stable_reserve / energy_reserve, 6)
        return {
            "physicsVersion": PHYSICS_VERSION,
            "hour": hour,
            "gridLoad": grid_load,
            "generation": generation,
            "price": price,
            "swapFee": round(swap_fee, 3),
            "energyReserve": round(energy_reserve, 1),
            "stableReserve": round(stable_reserve, 1),
            "reward": self._compute_reward(grid_imbalance, generation, swap_fee),
            "gridImbalance": grid_imbalance,
            "nodes": nodes,
            "slashEvents": [],
        }

    # ── Simulation Step ─────────────────────────────────────────────
    def step(self, swap_fee: float = 0.0134, energy_reserve: float = 5000.0,
             stable_reserve: float = 421.0):
        """Advance one interval at self.current_hour, then increment the clock."""
        hour = self.current_hour
        true_gen_kw = []
        true_load_kw = []
        reported_gen_kw = []
        reported_load_kw = []
        slash_events = []

        for i, node in enumerate(self.nodes):
            base_solar, base_demand = self._base_solar_load(hour, i, node)
            solar_noise = float(self._solar_rng.normal(0.0, self.noise_std)) if (base_solar > 0.0 and self.noise_std > 0.0 and self.external_profile is None) else 0.0
            # Keep nighttime generation strictly 0.0 (no stochastic solar in darkness).
            true_gen = max(0.0, base_solar + solar_noise) if base_solar > 0.0 else 0.0

            load_noise = float(self._load_rng.normal(0.0, self.noise_std)) if (self.noise_std > 0.0 and self.external_profile is None) else 0.0
            true_load = max(0.0, base_demand + load_noise)

            reported_gen = true_gen * 0.1 if i == self._chaos_malicious else true_gen
            if i in self.reported_override:
                reported_gen = self.reported_override[i]

            true_gen_kw.append(true_gen)
            true_load_kw.append(true_load)
            reported_gen_kw.append(reported_gen)
            reported_load_kw.append(true_load)

            if i in self._slashed_nodes:
                penalty = round(float(self._event_rng.uniform(10.0, 80.0)), 2)
                slash_events.append({
                    "node": node["id"],
                    "penalty_usdc": penalty,
                })
                self._slashed_nodes.discard(i)

        caps = [node["battery_capacity"] for node in self.nodes]
        settlement = settle_interval(
            true_gen_kw,
            true_load_kw,
            self._stored_kwh,
            caps,
            interval_hours=self.interval_hours,
            eta_charge=self.eta_charge,
            eta_discharge=self.eta_discharge,
            max_charge_kw=self.max_charge_kw,
            max_discharge_kw=self.max_discharge_kw,
            min_soc_pct=self.min_soc_pct,
            max_soc_pct=self.max_soc_pct,
            allow_neighbor_trade=self.allow_neighbor_trade,
            allow_grid_import=self.allow_grid_import,
            allow_grid_export=self.allow_grid_export,
        )

        reported_gen_total = 0.0
        reported_load_total = 0.0
        for i, node in enumerate(self.nodes):
            rec = settlement["nodes"][i]
            self._stored_kwh[i] = rec["new_stored_kwh"]
            node["current_gen"] = round(reported_gen_kw[i], 2)
            node["current_load"] = round(reported_load_kw[i], 2)
            node["battery_soc"] = round(rec["soc_pct"], 2)
            reported_gen_total += node["current_gen"]
            reported_load_total += node["current_load"]
            rec["true_gen_kw"] = true_gen_kw[i]
            rec["true_load_kw"] = true_load_kw[i]
            rec["reported_gen_kw"] = reported_gen_kw[i]
            rec["reported_load_kw"] = reported_load_kw[i]

        generation = round(reported_gen_total, 2)
        grid_load = round(reported_load_total, 2)
        grid_imbalance = round(generation - grid_load, 2)
        price = round(stable_reserve / energy_reserve, 6)

        true_gen_sum = sum(true_gen_kw)
        true_load_sum = sum(true_load_kw)
        truth = {
            **settlement,
            "hour": hour,
            "stepIndex": self.step_index,
            "true_generation_kw": true_gen_sum,
            "true_load_kw": true_load_sum,
            "true_imbalance_kw": true_gen_sum - true_load_sum,
            "reported_generation_kw": sum(reported_gen_kw),
            "reported_load_kw": sum(reported_load_kw),
        }
        self.last_truth = truth

        self.step_index += 1
        self.current_hour = (self.current_hour + self.interval_hours) % 24.0

        return {
            "physicsVersion": PHYSICS_VERSION,
            "hour": hour,
            "gridLoad": grid_load,
            "generation": generation,
            "price": price,
            "swapFee": round(swap_fee, 3),
            "energyReserve": round(energy_reserve, 1),
            "stableReserve": round(stable_reserve, 1),
            "reward": self._compute_reward(grid_imbalance, generation, swap_fee),
            "gridImbalance": grid_imbalance,
            "nodes": [node.copy() for node in self.nodes],
            "slashEvents": slash_events,
            "truth": truth,
        }
