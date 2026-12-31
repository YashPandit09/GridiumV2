"""Seeded 48-interval scenario builder and energy-balance replay verifier."""
from datetime import datetime, timedelta, timezone
import json
import math
from pathlib import Path

from physics import BALANCE_TOLERANCE_KWH, PHYSICS_VERSION, AegisGridPhysics

INTERVALS_PER_DAY = 48
DAY_START = datetime(2000, 1, 1, 0, 0, tzinfo=timezone.utc)


def _utc_iso(dt: datetime) -> str:
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _households(physics):
    return [
        {
            "nodeId": i,
            "id": n["id"],
            "baseLoadKw": n["base_load"],
            "solarCapacityKw": n["solar_capacity"],
            "batteryCapacityKwh": n["battery_capacity"],
            "initialSocPct": physics.initial_soc_pct,
            "minSocPct": physics.min_soc_pct,
            "maxSocPct": physics.max_soc_pct,
            "etaCharge": physics.eta_charge,
            "etaDischarge": physics.eta_discharge,
            "maxChargeKw": physics.max_charge_kw,
            "maxDischargeKw": physics.max_discharge_kw,
        }
        for i, n in enumerate(physics.nodes)
    ]


def build_day_scenario(
    seed: int = 42,
    name: str = "normal",
    events: dict[int, list[str]] | None = None,
    physics_kwargs: dict | None = None,
) -> dict:
    """Freeze 48 half-hour intervals with stable IDs and separate truth/reported records."""
    if type(seed) is not int or seed < 0:
        raise ValueError("A nonnegative integer replay seed is required")
    kwargs = dict(physics_kwargs or {})
    physics = AegisGridPhysics(seed=seed, **kwargs)
    if physics.interval_hours != 0.5:
        raise ValueError("A replay day requires 48 half-hour intervals")
    event_map = events or {}
    if any(type(i) is not int or not 0 <= i < INTERVALS_PER_DAY for i in event_map):
        raise ValueError("Event indices must be integers from 0 through 47")

    households = _households(physics)

    intervals = []
    for idx in range(INTERVALS_PER_DAY):
        active_events = list(event_map.get(idx, ()))
        for evt in active_events:
            if evt == "reset":
                physics.reset_chaos()
            else:
                physics.inject_chaos(evt)

        raw = physics.step()
        step = idx + 1
        sim_time = _utc_iso(DAY_START + timedelta(minutes=idx * 30))
        intervals.append({
            "intervalId": f"day-{seed}-i{idx:02d}",
            "index": idx,
            "step": step,
            "hour": raw["hour"],
            "simTime": sim_time,
            "events": active_events,
            "reported": {
                "generation": raw["generation"],
                "gridLoad": raw["gridLoad"],
                "gridImbalance": raw["gridImbalance"],
                "slashEvents": raw["slashEvents"],
                "nodes": [
                    {
                        "nodeId": i,
                        "id": n["id"],
                        "generationKW": n["current_gen"],
                        "loadKW": n["current_load"],
                        "socPct": n["battery_soc"],
                    }
                    for i, n in enumerate(raw["nodes"])
                ],
            },
            "truth": raw["truth"],
        })

    return {
        "schemaVersion": 1,
        "physicsVersion": PHYSICS_VERSION,
        "scenarioName": name,
        "physicsOptions": kwargs,
        "seed": seed,
        "timezone": "UTC",
        "date": "2000-01-01",
        "intervalHours": physics.interval_hours,
        "toleranceKwh": BALANCE_TOLERANCE_KWH,
        "households": households,
        "intervals": intervals,
    }


def _check_power(row, model, check):
    """Reconcile unrounded physical and meter totals separately, then check the display."""
    t, public = row["truth"], row["reported"]
    nodes = t["nodes"]
    check("charge efficiency", t["etaCharge"], model.eta_charge)
    check("discharge efficiency", t["etaDischarge"], model.eta_discharge)
    for source in ("true", "reported"):
        generation = math.fsum(n[f"{source}_gen_kw"] for n in nodes)
        load = math.fsum(n[f"{source}_load_kw"] for n in nodes)
        check(source + " generation", t[f"{source}_generation_kw"], generation)
        check(source + " load", t[f"{source}_load_kw"], load)
        if source == "true":
            check("true imbalance", t["true_imbalance_kw"], generation - load)

    if len(public["nodes"]) != len(nodes):
        raise AssertionError(f"{row['intervalId']} incomplete meter inventory")
    for i, (meter, node) in enumerate(zip(public["nodes"], nodes)):
        if type(meter["nodeId"]) is not int or meter["nodeId"] != i or meter["id"] != model.nodes[i]["id"]:
            raise AssertionError(f"{row['intervalId']} meter identity conflict")
        for label, key in (("generationKW", "reported_gen_kw"), ("loadKW", "reported_load_kw"),
                           ("socPct", "soc_pct")):
            check(label, meter[label], round(node[key], 2))
    generation = round(math.fsum(n["generationKW"] for n in public["nodes"]), 2)
    load = round(math.fsum(n["loadKW"] for n in public["nodes"]), 2)
    check("display generation", public["generation"], generation)
    check("display load", public["gridLoad"], load)
    check("display imbalance", public["gridImbalance"], round(generation - load, 2))


def _check_replay(row, model, check):
    """Supplement independent accounting with a deterministic dispatch replay."""
    for event in row["events"]:
        if event == "reset":
            model.reset_chaos()
        else:
            model.inject_chaos(event)
    expected = model.step()
    saved = row["truth"]
    if row["reported"]["slashEvents"] != expected["slashEvents"]:
        raise AssertionError(f"{row['intervalId']} event mismatch")
    for node, reference in zip(saved["nodes"], expected["truth"]["nodes"], strict=True):
        for field, value in reference.items():
            check(f"node {node['nodeId']} {field}", node[field], value)
    deliveries = expected["truth"]["internal_deliveries"]
    if len(saved["internal_deliveries"]) != len(deliveries):
        raise AssertionError(f"{row['intervalId']} transfer count mismatch")
    for actual, reference in zip(saved["internal_deliveries"], deliveries):
        for field, value in reference.items():
            check(field, actual[field], value)


def verify_day_balance(day: dict, tolerance_kwh: float = BALANCE_TOLERANCE_KWH) -> dict:
    """Recompute conservation checks across all 48 intervals from unrounded truth rows."""
    if not math.isfinite(tolerance_kwh) or tolerance_kwh <= 0:
        raise ValueError("Expected a finite positive tolerance")
    households = day["households"]
    if not households or day["intervalHours"] != 0.5:
        raise ValueError("Expected a populated half-hour scenario")
    if (day["schemaVersion"] != 1 or day["physicsVersion"] != PHYSICS_VERSION
            or day["toleranceKwh"] != BALANCE_TOLERANCE_KWH
            or day["date"] != DAY_START.date().isoformat() or day["timezone"] != "UTC"
            or type(day["seed"]) is not int or day["seed"] < 0):
        raise ValueError("Unsupported scenario header. Verify archived runs with their original model")
    model = AegisGridPhysics(seed=day["seed"], **day["physicsOptions"])
    if model.interval_hours != 0.5 or households != _households(model):
        raise AssertionError("Household specifications differ from seed or configured options")
    previous = [h["batteryCapacityKwh"] * (h.get("initialSocPct", 50) / 100) for h in households]
    intervals = day["intervals"]
    if len(intervals) != INTERVALS_PER_DAY:
        raise ValueError(f"Expected {INTERVALS_PER_DAY} intervals, got {len(intervals)}")

    max_agg_err = 0.0
    max_node_err = 0.0
    max_bat_err = 0.0
    totals = {
        "generation_kwh": 0.0,
        "requested_load_kwh": 0.0,
        "served_load_kwh": 0.0,
        "unserved_kwh": 0.0,
        "charge_kwh": 0.0,
        "discharge_kwh": 0.0,
        "charge_loss_kwh": 0.0,
        "discharge_loss_kwh": 0.0,
        "spill_kwh": 0.0,
        "imported_ext_kwh": 0.0,
        "exported_ext_kwh": 0.0,
        "internal_trade_kwh": 0.0,
        "line_loss_kwh": 0.0,
    }

    for idx, row in enumerate(intervals):
        t = row["truth"]
        nodes = t["nodes"]
        interval = row["intervalId"]

        def check(field, actual, expected):
            if type(actual) not in (int, float):
                raise AssertionError(f"{interval} {field}: expected a number")
            error = abs(actual - expected)
            if not math.isfinite(error) or error > tolerance_kwh:
                raise AssertionError(f"{interval} {field}: {actual} != {expected}")
            return error

        if (interval != f"day-{day['seed']}-i{idx:02d}" or row["index"] != idx
                or row["step"] != idx + 1 or t["stepIndex"] != idx
                or row["simTime"] != _utc_iso(DAY_START + timedelta(minutes=idx * 30))
                or row["hour"] != idx / 2 or t["hour"] != idx / 2 or t["intervalHours"] != 0.5
                or t["physicsVersion"] != day["physicsVersion"] or len(nodes) != len(households)):
            raise AssertionError(f"Invalid interval identity or cadence at step {idx + 1}")

        _check_power(row, model, check)
        if not model.allow_neighbor_trade and t["internal_deliveries"]:
            raise AssertionError(f"{interval} neighbor transfers disabled")
        interval_node_error = interval_battery_error = 0.0
        # Derive flows from individual transfers and raw readings, never from
        # the precomputed error fields that accompany an imported report.
        imports = [0.0] * len(nodes)
        exports = [0.0] * len(nodes)
        for delivery in t["internal_deliveries"]:
            a, b, amount = delivery["fromNode"], delivery["toNode"], delivery["energyKwh"]
            if not (type(a) is type(b) is int and 0 <= a < len(nodes) and 0 <= b < len(nodes)
                    and a != b and math.isfinite(amount) and amount > 0):
                raise AssertionError(f"{interval} invalid transfer")
            exports[a] += amount
            imports[b] += amount

        for i, (node, h) in enumerate(zip(nodes, households)):
            if type(node["nodeId"]) is not int or node["nodeId"] != i or h["nodeId"] != i:
                raise AssertionError(f"{interval} household ID conflict")
            if any(not math.isfinite(v) or v < 0 for k, v in node.items() if 'error' not in k):
                raise AssertionError(f"{interval} invalid household reading")
            if not model.allow_grid_import and node["ext_import_kwh"] != 0:
                raise AssertionError(f"{interval} grid import disabled")
            if not model.allow_grid_export and node["ext_export_kwh"] != 0:
                raise AssertionError(f"{interval} grid export disabled")
            check("generation", node["generation_kwh"], node["true_gen_kw"] * 0.5)
            check("demand", node["requested_load_kwh"], node["true_load_kw"] * 0.5)
            check("unserved", node["unserved_kwh"], node["requested_load_kwh"] - node["served_load_kwh"])
            check("internal imports", node["internal_import_kwh"], imports[i])
            check("internal exports", node["internal_export_kwh"], exports[i])
            check("imports", node["imported_kwh"], imports[i] + node["ext_import_kwh"])
            check("exports", node["exported_kwh"], exports[i] + node["ext_export_kwh"])
            charge, discharge = node["charge_kwh"], node["discharge_kwh"]
            if (charge > h["maxChargeKw"] * 0.5 or discharge > h["maxDischargeKw"] * 0.5
                    or (charge and discharge)):
                raise AssertionError(f"{interval} invalid battery dispatch")
            check("charge loss", node["charge_loss_kwh"], charge * (1 - h["etaCharge"]))
            check("discharge loss", node["discharge_loss_kwh"], discharge * (1 / h["etaDischarge"] - 1))
            check("continuity", node["old_stored_kwh"], previous[i])
            stored = node["new_stored_kwh"]
            expected = previous[i] + charge * h["etaCharge"] - discharge / h["etaDischarge"]
            interval_battery_error = max(interval_battery_error, check("storage", stored, expected))
            check("battery error", node["battery_error_kwh"], stored - expected)
            previous[i] = stored
            capacity = h["batteryCapacityKwh"]
            if not (capacity * h.get("minSocPct", 0) / 100 - tolerance_kwh <= stored
                    <= capacity * h.get("maxSocPct", 100) / 100 + tolerance_kwh):
                raise AssertionError(f"{interval} storage out of bounds")
            check("state of charge", node["soc_pct"], stored / capacity * 100 if capacity else 0)
            supply = node["generation_kwh"] + node["imported_kwh"] + discharge
            used = node["served_load_kwh"] + node["exported_kwh"] + charge + node["spill_kwh"]
            interval_node_error = max(interval_node_error, check("household balance", supply, used))
            check("household error", node["balance_error_kwh"], supply - used)

        max_bat_err = max(max_bat_err, interval_battery_error)
        max_node_err = max(max_node_err, interval_node_error)
        check("max battery error", t["max_battery_error_kwh"], interval_battery_error)
        check("max node error", t["max_node_balance_error_kwh"], interval_node_error)

        aliases = {"imported_ext_kwh": "ext_import_kwh", "exported_ext_kwh": "ext_export_kwh",
                   "internal_trade_kwh": "internal_export_kwh"}
        for key in totals:
            field = aliases.get(key, key)
            value = 0 if key == "line_loss_kwh" else math.fsum(n[field] for n in nodes)
            check(key, t[key], value)
            totals[key] += value
        supply = t["generation_kwh"] + t["imported_ext_kwh"] + t["discharge_kwh"]
        used = t["served_load_kwh"] + t["exported_ext_kwh"] + t["charge_kwh"] + t["spill_kwh"]
        check("aggregate error", t["balance_error_kwh"], supply - used)
        max_agg_err = max(max_agg_err, check("aggregate balance", supply, used))
        _check_replay(row, model, check)

    return {
        "intervalCount": len(intervals),
        "maxAggBalanceErrorKwh": max_agg_err,
        "maxNodeBalanceErrorKwh": max_node_err,
        "maxBatteryErrorKwh": max_bat_err,
        "totals": totals,
    }


def write_fixture(path: Path, seed: int = 42, name: str = "normal") -> dict:
    day = build_day_scenario(seed=seed, name=name)
    verify_day_balance(day)
    path.parent.mkdir(parents=True, exist_ok=True)
    header = {k: v for k, v in day.items() if k != "intervals"}
    lines = [json.dumps(header, separators=(",", ":"))[:-1] + ',"intervals":[']
    for idx, row in enumerate(day["intervals"]):
        suffix = "," if idx < len(day["intervals"]) - 1 else ""
        lines.append(json.dumps(row, separators=(",", ":")) + suffix)
    lines.append("]}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return day


if __name__ == "__main__":
    out = Path(__file__).resolve().parents[1] / "fixtures" / "day.json"
    summary = verify_day_balance(write_fixture(out))
    print(f"Wrote {out} ({summary['intervalCount']} intervals, max_err={summary['maxAggBalanceErrorKwh']:.2e} kWh)")
