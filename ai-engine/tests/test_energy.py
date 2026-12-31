"""Phase 3 tests for energy accounting, seeded replay, truth separation, and data provenance."""
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import aegis_env
import physics
import preprocess_data
import scenarios

ROOT = Path(__file__).resolve().parents[2]
CASES_PATH = ROOT / "fixtures" / "energy-cases.json"
DAY_PATH = ROOT / "fixtures" / "day.json"
SAMPLE_CSV = ROOT / "fixtures" / "sample_day.csv"
TOL = physics.BALANCE_TOLERANCE_KWH


def _load_cases():
    return json.loads(CASES_PATH.read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", _load_cases(), ids=lambda c: c["name"])
def test_energy_case_fixtures(case):
    result = physics.settle_interval(
        case["gen_kw"],
        case["load_kw"],
        case["stored_kwh"],
        case["capacity_kwh"],
        **case["params"],
    )
    assert abs(result["balance_error_kwh"]) <= TOL
    assert result["max_node_balance_error_kwh"] <= TOL
    assert result["max_battery_error_kwh"] <= TOL
    assert abs(result["unserved_kwh"] - (result["requested_load_kwh"] - result["served_load_kwh"])) <= TOL

    expected = case["expected"]
    for key, value in expected.items():
        if key == "new_stored_kwh":
            np.testing.assert_allclose([n["new_stored_kwh"] for n in result["nodes"]], value, atol=TOL)
        elif key == "soc_pct":
            np.testing.assert_allclose([n["soc_pct"] for n in result["nodes"]], value, atol=1e-6)
        elif key == "internal_deliveries_count":
            assert len(result["internal_deliveries"]) == value
        else:
            assert result[key] == pytest.approx(value, abs=TOL)


def test_charge_discharge_rate_and_export_option():
    # Rate limit caps bus-side charging even with abundant battery room.
    charged = physics.settle_interval(
        [10.0], [0.0], [5.0], [20.0],
        interval_hours=0.5, eta_charge=0.9, max_charge_kw=2.0,
        allow_neighbor_trade=False, allow_grid_export=True,
    )
    assert charged["charge_kwh"] == pytest.approx(1.0, abs=TOL)
    assert charged["charge_loss_kwh"] == pytest.approx(0.1, abs=TOL)
    assert charged["exported_ext_kwh"] == pytest.approx(4.0, abs=TOL)
    assert charged["spill_kwh"] == pytest.approx(0.0, abs=TOL)
    assert abs(charged["balance_error_kwh"]) <= TOL

    # Empty battery cannot discharge; rate limit caps discharge when energy exists.
    empty = physics.settle_interval(
        [0.0], [6.0], [0.0], [10.0],
        interval_hours=0.5, eta_discharge=0.9, max_discharge_kw=2.0,
        allow_neighbor_trade=False, allow_grid_import=False,
    )
    assert empty["discharge_kwh"] == 0.0
    assert empty["unserved_kwh"] == pytest.approx(3.0, abs=TOL)

    limited = physics.settle_interval(
        [0.0], [6.0], [10.0], [10.0],
        interval_hours=0.5, eta_discharge=0.9, max_discharge_kw=2.0,
        allow_neighbor_trade=False, allow_grid_import=False,
    )
    assert limited["discharge_kwh"] == pytest.approx(1.0, abs=TOL)
    assert limited["unserved_kwh"] == pytest.approx(2.0, abs=TOL)
    assert abs(limited["balance_error_kwh"]) <= TOL


def test_seeded_replay_variation_and_nighttime_zero():
    day_a = scenarios.build_day_scenario(seed=7, name="normal")
    day_b = scenarios.build_day_scenario(seed=7, name="normal")
    day_c = scenarios.build_day_scenario(seed=8, name="normal")
    assert day_a == day_b
    assert day_a["intervals"][24]["truth"]["generation_kwh"] != day_c["intervals"][24]["truth"]["generation_kwh"]

    summary = scenarios.verify_day_balance(day_a)
    assert summary["intervalCount"] == 48
    assert summary["maxAggBalanceErrorKwh"] <= TOL
    assert summary["maxNodeBalanceErrorKwh"] <= TOL
    assert summary["maxBatteryErrorKwh"] <= TOL

    # Outside 06:00-18:00 generation is strictly zero.
    for row in day_a["intervals"]:
        if row["hour"] < 6.0 or row["hour"] > 18.0:
            assert row["truth"]["generation_kwh"] == 0.0
            assert all(n["generationKW"] == 0.0 for n in row["reported"]["nodes"])


def test_day_fixture_balances_and_has_stable_ids():
    day = json.loads(DAY_PATH.read_text(encoding="utf-8"))
    assert day["physicsVersion"] == physics.PHYSICS_VERSION
    assert day["intervalHours"] == 0.5
    ids = [row["intervalId"] for row in day["intervals"]]
    assert len(ids) == 48 and len(set(ids)) == 48
    summary = scenarios.verify_day_balance(day)
    assert summary["maxAggBalanceErrorKwh"] <= TOL


def test_all_chaos_scenarios_conserve_energy_across_seeds():
    events = {12: ["cloud_cover"], 20: ["malicious_actor"], 30: ["peak_demand"], 36: ["delivery_fail"], 40: ["reset"]}
    for seed in (0, 1, 42):
        day = scenarios.build_day_scenario(seed=seed, name="chaos_mix", events=events)
        summary = scenarios.verify_day_balance(day)
        assert summary["intervalCount"] == 48
        assert summary["maxAggBalanceErrorKwh"] <= TOL
        assert summary["maxNodeBalanceErrorKwh"] <= TOL
        assert summary["maxBatteryErrorKwh"] <= TOL


def test_reported_override_and_malicious_actor_preserve_truth():
    clean = physics.AegisGridPhysics(seed=11)
    tampered = physics.AegisGridPhysics(seed=11)
    tampered.inject_chaos("malicious_actor")
    tampered.set_reported_generation(0, 99.0)

    for _ in range(30):
        r_clean = clean.step()
        r_tamp = tampered.step()
        assert r_tamp["truth"]["generation_kwh"] == pytest.approx(r_clean["truth"]["generation_kwh"], abs=TOL)
        assert r_tamp["truth"]["served_load_kwh"] == pytest.approx(r_clean["truth"]["served_load_kwh"], abs=TOL)
        assert r_tamp["truth"]["unserved_kwh"] == pytest.approx(r_clean["truth"]["unserved_kwh"], abs=TOL)
        assert r_tamp["truth"]["max_node_balance_error_kwh"] <= TOL
        assert r_tamp["truth"]["max_battery_error_kwh"] <= TOL
        np.testing.assert_allclose(tampered._stored_kwh, clean._stored_kwh, atol=TOL)
        # Override altered reported reading for node 0 without changing physical generation.
        assert r_tamp["nodes"][0]["current_gen"] == 99.0
        assert r_tamp["truth"]["nodes"][0]["true_gen_kw"] == pytest.approx(
            r_clean["truth"]["nodes"][0]["true_gen_kw"], abs=TOL
        )


def test_reset_does_not_consume_half_hour_and_hides_truth_from_api():
    env = aegis_env.AegisEnv()
    obs0, _ = env.reset(seed=99)
    assert env.physics.current_hour == 0.0
    assert env.physics.step_index == 0
    assert env.last_truth is None
    assert all(s == 50.0 for s in [n["battery_soc"] for n in env.physics.nodes])
    assert obs0.shape == (7,)

    _, _, _, _, info = env.step([0.0134])
    assert info["hour"] == 0.0
    assert env.physics.current_hour == 0.5
    assert env.physics.step_index == 1
    assert "truth" in info

    # Ensure main.snapshot() strips hidden physical truth from public tick payload.
    import main

    public = json.loads(main.snapshot(info, "run-test", 1))
    assert "truth" not in public
    assert public["simTime"] == "2000-01-01T00:00:00.000Z"
    assert public["hour"] == 0.0
    assert public["physicsVersion"] == physics.PHYSICS_VERSION


def test_preprocess_alignment_causal_imputation_and_day_split(tmp_path):
    # Two-day synthetic solar/weather in 2020 vs two-day load in 2006 (different dates -> synthetic combination).
    sw_idx = pd.date_range("2020-05-15 00:00", periods=96, freq="30min", tz="UTC")
    ld_idx = pd.date_range("2006-12-16 00:00", periods=96, freq="30min", tz="UTC")
    sw = pd.DataFrame({
        "solar_kw": np.where((sw_idx.hour >= 6) & (sw_idx.hour <= 18), 5.0, 0.0),
        "irradiation": np.where((sw_idx.hour >= 6) & (sw_idx.hour <= 18), 0.8, 0.0),
        "ambient_temp": np.linspace(15.0, 28.0, 96),
    }, index=sw_idx)
    # Introduce a negative clip candidate, a leading NaN, and a mid-series NaN.
    sw.iloc[0, 0] = np.nan
    sw.iloc[2, 0] = -1.5
    sw.iloc[20, 0] = np.nan
    # Encode load as local half-hour slot so we can verify slot alignment explicitly.
    load = pd.Series(
        (ld_idx.hour * 2 + ld_idx.minute // 30).astype(float),
        index=ld_idx,
        name="load_kw",
    )

    # Put an extreme spike on eval day to prove normalizers fit strictly on train days.
    load.iloc[60] = 99.0
    df, report = preprocess_data.process_frames(sw, load, train_fraction=0.5, allow_future_fill=False)
    assert report["syntheticCombination"] is True
    assert report["alignmentMethod"] == "local_half_hour_slot"
    assert report["imputation"]["allowFutureFill"] is False
    # Leading NaN filled with 0.0 (not backfilled from future); negative clipped once.
    assert df["solar_kw"].iloc[0] == 0.0
    assert report["imputation"]["fallbackZeroFilled"]["solar_kw"] == 1
    assert report["physicalClipped"]["solar_kw"] == 1
    # Local half-hour slot matches across 2020 and 2006 (except the injected eval spike).
    expected_slots = (sw_idx.hour * 2 + sw_idx.minute // 30).to_numpy(dtype=float).copy()
    expected_slots[60] = 99.0
    np.testing.assert_allclose(df["load_kw"].to_numpy(), expected_slots)
    assert report["normalizationConstants"]["load_max_kw"] == pytest.approx(47.0, abs=1e-4)
    assert report["normClipped"]["eval"]["load_norm"] == 1
    assert df["load_norm"].iloc[60] == 1.0
    # Day split keeps calendar days strictly disjoint.
    train_days = set(report["split"]["trainDays"])
    eval_days = set(report["split"]["evalDays"])
    assert train_days and eval_days and train_days.isdisjoint(eval_days)
    assert set(df.loc[df["split"] == "train"].index.strftime("%Y-%m-%d")) == train_days
    assert set(df.loc[df["split"] == "eval"].index.strftime("%Y-%m-%d")) == eval_days

    # End-to-end sample CSV run produces zero NaNs and requires no private files.
    sample = pd.read_csv(SAMPLE_CSV, parse_dates=["timestamp"]).set_index("timestamp").sort_index()
    sample_df, sample_report = preprocess_data.process_frames(
        sample[["solar_kw", "irradiation", "ambient_temp"]], sample["load_kw"]
    )
    assert len(sample_df) == 48
    assert sample_df.isna().sum().sum() == 0
    assert sample_report["syntheticCombination"] is False
    assert sample_report["split"]["singleDayOnly"] is True
    assert sample_df.loc[sample_df.index.hour < 6, "solar_kw"].eq(0.0).all()
