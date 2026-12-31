"""Exercise corrupted ledgers independently from the producer's error counters."""
import json
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from physics import AegisGridPhysics, settle_interval
from scenarios import build_day_scenario, verify_day_balance


@pytest.mark.parametrize("key, value", [
    ("gen_kw", [float("nan")]), ("load_kw", [-1]), ("stored_kwh", [11]),
    ("capacity_kwh", [-1]), ("interval_hours", float("inf")),
    ("max_charge_kw", float("nan")), ("line_loss_kwh", 0.1),
])
def test_invalid_inputs_are_never_silently_settled(key, value):
    inputs = dict(gen_kw=[2], load_kw=[0], stored_kwh=[2], capacity_kwh=[10])
    inputs[key] = value
    with pytest.raises(ValueError):
        settle_interval(**inputs)


def test_minimum_charge_and_grid_import():
    entry = settle_interval([0], [6], [3], [10], min_soc_pct=20, allow_grid_import=True)
    assert entry["nodes"][0]["new_stored_kwh"] == pytest.approx(2)
    assert entry["discharge_kwh"] == pytest.approx(.9)
    assert entry["imported_ext_kwh"] == pytest.approx(2.1)
    assert entry["unserved_kwh"] == 0


@pytest.mark.parametrize("field", [
    "new_stored_kwh", "old_stored_kwh", "served_load_kwh", "true_gen_kw",
    "internal_import_kwh", "discharge_loss_kwh", "soc_pct",
])
def test_recompute_even_when_saved_errors_claim_success(field):
    day = build_day_scenario(seed=42)
    day["intervals"][2]["truth"]["nodes"][0][field] += 123
    with pytest.raises(AssertionError, match="day-42-i02"):
        verify_day_balance(day)


def test_corrupt_day_and_unsupported_scenarios():
    day = build_day_scenario()
    day["intervals"][1] = day["intervals"][0]
    with pytest.raises(AssertionError):
        verify_day_balance(day)
    for options in [dict(events={48: ["reset"]}), dict(events={2: ["unknown"]}),
                    dict(physics_kwargs={"interval_hours": 1})]:
        with pytest.raises(ValueError):
            build_day_scenario(**options)


@pytest.mark.parametrize("field", [
    "true_generation_kw", "true_load_kw", "true_imbalance_kw", "reported_generation_kw",
    "reported_load_kw", "etaCharge", "etaDischarge", "max_node_balance_error_kwh",
    "max_battery_error_kwh", "balance_error_kwh",
])
def test_corrupt_power_totals_and_diagnostics(field):
    day = build_day_scenario()
    day["intervals"][0]["truth"][field] += 123
    with pytest.raises(AssertionError, match="day-42-i00"):
        verify_day_balance(day)


def test_disabled_import_cannot_be_hidden_as_spill():
    day = build_day_scenario()
    truth = day["intervals"][0]["truth"]
    node = truth["nodes"][0]
    for key in ("ext_import_kwh", "imported_kwh", "spill_kwh"):
        node[key] += 1
    truth["imported_ext_kwh"] += 1
    truth["spill_kwh"] += 1
    with pytest.raises(AssertionError, match="import"):
        verify_day_balance(day)


@pytest.mark.parametrize("option", ["allow_grid_import", "allow_grid_export", "allow_neighbor_trade"])
def test_dispatch_permissions_bind_even_when_energy_balances(option):
    day = build_day_scenario(physics_kwargs={option: True, "max_charge_kw": 0, "max_discharge_kw": 0})
    report = verify_day_balance(day)
    key = {"allow_grid_import": "imported_ext_kwh", "allow_grid_export": "exported_ext_kwh",
           "allow_neighbor_trade": "internal_trade_kwh"}[option]
    assert report["totals"][key] > 0
    day["physicsOptions"][option] = False
    with pytest.raises(AssertionError):
        verify_day_balance(day)


@pytest.mark.parametrize("key", ["generation", "gridLoad", "gridImbalance", "socPct", "nodeId"])
def test_public_readings_match_corresponding_reported_values(key):
    day = build_day_scenario(events={12: ["malicious_actor"]})
    verify_day_balance(day)
    public = day["intervals"][22]["reported"]
    (public if key in public else public["nodes"][0])[key] += 1
    with pytest.raises(AssertionError, match="day-42-i22"):
        verify_day_balance(day)


def test_permissions_are_booleans_and_configuration_is_checked():
    with pytest.raises(ValueError):
        build_day_scenario(physics_kwargs={"allow_grid_import": "false"})
    day = build_day_scenario()
    day["households"][0]["maxChargeKw"] = 9000
    with pytest.raises(AssertionError):
        verify_day_balance(day)


def test_event_list_and_report_cannot_diverge():
    day = build_day_scenario()
    day["intervals"][24]["events"].append("cloud_cover")
    with pytest.raises(AssertionError, match="day-42-i24"):
        verify_day_balance(day)


def test_enabled_import_cannot_be_hidden_as_spill():
    day = build_day_scenario(physics_kwargs={"allow_grid_import": True})
    truth = day["intervals"][0]["truth"]
    for field in ("ext_import_kwh", "imported_kwh", "spill_kwh"):
        truth["nodes"][0][field] += 1
    truth["imported_ext_kwh"] += 1
    truth["spill_kwh"] += 1
    with pytest.raises(AssertionError, match="day-42-i00"):
        verify_day_balance(day)


def test_replay_fixture_and_sunset():
    frozen = json.loads((Path(__file__).resolve().parents[2] / "fixtures/day.json").read_text())
    day = build_day_scenario(seed=frozen["seed"], physics_kwargs=frozen["physicsOptions"])
    for saved, new in zip(frozen["intervals"], day["intervals"], strict=True):
        assert saved["intervalId"] == new["intervalId"]
        for a, b in zip(saved["truth"]["nodes"], new["truth"]["nodes"], strict=True):
            assert a == pytest.approx(b, abs=1e-9, rel=0)
        if new["hour"] >= 18 or new["hour"] <= 6:
            assert new["truth"]["generation_kwh"] == 0
    env = AegisGridPhysics(seed=42)
    first = env.step()
    values = first["nodes"][0].copy()
    env.step()
    assert first["nodes"][0] == values
    with pytest.raises(ValueError):
        env.set_reported_generation(0, float("nan"))
