"""Seeded 48-interval scenario builder and energy-balance replay verifier."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

from physics import BALANCE_TOLERANCE_KWH, PHYSICS_VERSION, AegisGridPhysics

INTERVALS_PER_DAY = 48
DAY_START = datetime(2000, 1, 1, 0, 0, tzinfo=timezone.utc)


def _utc_iso(dt: datetime) -> str:
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def build_day_scenario(
    seed: int = 42,
    name: str = "normal",
    events: dict[int, list[str]] | None = None,
    physics_kwargs: dict | None = None,
) -> dict:
    """Freeze 48 half-hour intervals with stable IDs and separate truth/reported records."""
    kwargs = dict(physics_kwargs or {})
    physics = AegisGridPhysics(seed=seed, **kwargs)
    event_map = events or {}

    households = [
        {
            "nodeId": i,
            "id": n["id"],
            "baseLoadKw": n["base_load"],
            "solarCapacityKw": n["solar_capacity"],
            "batteryCapacityKwh": n["battery_capacity"],
            "etaCharge": physics.eta_charge,
            "etaDischarge": physics.eta_discharge,
            "maxChargeKw": physics.max_charge_kw,
            "maxDischargeKw": physics.max_discharge_kw,
        }
        for i, n in enumerate(physics.nodes)
    ]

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
        "seed": seed,
        "timezone": "UTC",
        "date": "2000-01-01",
        "intervalHours": physics.interval_hours,
        "toleranceKwh": BALANCE_TOLERANCE_KWH,
        "households": households,
        "intervals": intervals,
    }


def verify_day_balance(day: dict, tolerance_kwh: float = BALANCE_TOLERANCE_KWH) -> dict:
    """Recompute conservation checks across all 48 intervals from unrounded truth rows."""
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

    for row in intervals:
        t = row["truth"]
        agg_err = abs(
            (t["generation_kwh"] + t["imported_ext_kwh"] + t["discharge_kwh"])
            - (t["served_load_kwh"] + t["exported_ext_kwh"] + t["charge_kwh"]
               + t["spill_kwh"] + t["line_loss_kwh"])
        )
        max_agg_err = max(max_agg_err, agg_err)
        max_node_err = max(max_node_err, t["max_node_balance_error_kwh"])
        max_bat_err = max(max_bat_err, t["max_battery_error_kwh"])
        if agg_err > tolerance_kwh or t["max_node_balance_error_kwh"] > tolerance_kwh or t["max_battery_error_kwh"] > tolerance_kwh:
            raise AssertionError(f"Energy balance violation in {row['intervalId']}: agg={agg_err}")
        if abs(t["unserved_kwh"] - (t["requested_load_kwh"] - t["served_load_kwh"])) > tolerance_kwh:
            raise AssertionError(f"Unserved mismatch in {row['intervalId']}")
        for key in totals:
            totals[key] += t[key]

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
