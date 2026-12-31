import hashlib
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preprocess_data import process_frames, load_raw_datasets, SAMPLE_PATH


def inputs():
    idx = pd.date_range("2020-01-01", periods=96, freq="30min")
    solar = pd.DataFrame({"solar_kw": 1e-8, "irradiation": 1.0, "ambient_temp": 10.0}, index=idx)
    return solar, pd.Series(np.arange(96, dtype=float), index=idx)


def test_short_history_cannot_wrap_into_evaluation():
    solar, load = inputs()
    load.index -= pd.Timedelta(days=100)
    with pytest.raises(ValueError, match="Insufficient distinct load days"):
        process_frames(solar, load.iloc[:48])
    with pytest.raises(ValueError, match="complete load day"):
        process_frames(solar, inputs()[1].iloc[:48])


def test_missing_slot_does_not_move_other_dates():
    solar, load = inputs()
    solar = solar.drop(solar.index[10])
    load = load.drop(load.index[48])
    df, meta = process_frames(solar, load)
    assert len(df) == 96
    assert meta["missingTargetIntervals"] == 1
    assert meta["missingLoadHalfHourSlots"] == [0]
    assert df.iloc[48].load_kw == 0
    assert df.iloc[49].load_kw == 49
    assert df.iloc[48].split == "eval"
    assert df.iloc[48].imputed and df.iloc[10].imputed
    assert (df.solar_norm == 1).all()


def test_mapping_matches_local_wall_time_and_skips_partial_source_days():
    solar, _ = inputs()
    load = pd.Series(np.arange(97), index=pd.date_range("2006-01-01 23:30", periods=97, freq="30min"))
    frame, meta = process_frames(solar, load, tz_solar="Asia/Kolkata", tz_load="UTC")
    assert meta["loadDayMapping"] == {"2020-01-01": "2006-01-02", "2020-01-02": "2006-01-03"}
    assert frame.load_kw.tolist() == list(range(1, 97))


def test_invalid_data_rejected():
    solar, load = inputs()
    with pytest.raises(ValueError, match="duplicate"):
        process_frames(solar, pd.concat([load, load.iloc[:1]]))
    solar.iloc[1, 1] = np.inf
    with pytest.raises(ValueError, match="Infinite"):
        process_frames(solar, load)


@pytest.mark.parametrize("date", ["2007-03-24", "2007-10-27"])
def test_transition_dates_are_excluded_without_shifting_the_clock(date):
    solar, _ = inputs()
    idx = pd.date_range(date, periods=144, freq="30min")
    frame, meta = process_frames(solar, pd.Series(np.arange(144), index=idx),
                                 tz_solar="Asia/Kolkata", tz_load="Europe/Paris")
    assert meta["excludedLoadClockDays"] == [str(idx[48].date())]
    assert frame["load_kw"].tolist() == list(range(48)) + list(range(96, 144))
    assert not meta["settlementEligible"]


def test_cli_provenance_and_source_preservation(tmp_path):
    root = SAMPLE_PATH.parents[1]
    report = tmp_path / "report.json"
    command = [sys.executable, str(root / "ai-engine/preprocess_data.py"), "--sample",
               "--norm-output", str(tmp_path / "norm.json"), "--report", str(report), "--output"]
    subprocess.run([*command, str(tmp_path / "sample.csv")], check=True)
    meta = json.loads(report.read_text())
    assert meta["rowCount"] == 48 and meta["clockBasis"] == "explicit UTC sample"
    assert meta["inputManifest"]["sample"]["sha256"] == hashlib.sha256(SAMPLE_PATH.read_bytes()).hexdigest()
    assert not meta["settlementEligible"] and meta["split"]["singleDayOnly"]
    collision = subprocess.run([*command, str(report)], capture_output=True)
    assert collision.returncode != 0 and b"distinct outputs" in collision.stderr
    assert json.loads(report.read_text()) == meta


def test_public_manifest_describes_the_committed_inputs():
    manifest = json.loads((SAMPLE_PATH.parent / "input-manifest.json").read_text())
    sample, day = manifest["publicInputs"]
    parsed = pd.read_csv(SAMPLE_PATH, parse_dates=["timestamp"])
    assert len(parsed) == sample["rows"] == 48
    assert set(parsed.columns) == {"timestamp", *sample["units"]}
    assert parsed.timestamp.iloc[0] == pd.Timestamp(sample["start"])
    assert parsed.timestamp.iloc[-1] == pd.Timestamp(sample["end"])
    frozen = json.loads((SAMPLE_PATH.parent / "day.json").read_text())
    assert day["seed"] == frozen["seed"] and day["model"] == frozen["physicsVersion"]
    assert day["intervals"] == len(frozen["intervals"])
    assert day["households"] == len(frozen["households"])
    assert not manifest["settlementEligible"] and not day["externalInputs"]


def test_raw_partial_bins_and_duplicate_devices(tmp_path):
    solar, load, weather = [tmp_path / name for name in ("solar.csv", "load.txt", "weather.csv")]
    solar.write_text("DATE_TIME,PLANT_ID,SOURCE_KEY,AC_POWER\n15-05-2020 00:00,1,A,10\n")
    load.write_text("Date;Time;Global_active_power\n15/05/2020;00:00:00;1.0\n")
    weather.write_text("DATE_TIME,PLANT_ID,AMBIENT_TEMPERATURE,IRRADIATION\n2020-05-15 00:00,1,10,0\n")
    frame, series = load_raw_datasets(solar, load, weather)
    _, meta = process_frames(frame, series)
    assert meta["sourceQuality"]["solar"]["incompleteHalfHours"]["AC_POWER"] == 1
    assert meta["sourceQuality"]["load"]["incompleteHalfHours"]["Global_active_power"] == 1
    solar.write_text(solar.read_text() + "15-05-2020 00:00,1,A,10\n")
    with pytest.raises(ValueError, match="Duplicate source"):
        load_raw_datasets(solar, load, weather)


def test_plant_identity_mismatch(tmp_path):
    solar, load, weather = [tmp_path / name for name in ("solar.csv", "load.csv", "weather.csv")]
    solar.write_text("DATE_TIME,PLANT_ID,AC_POWER\n15-05-2020 00:00,1,0\n")
    load.write_text("Date;Time;Global_active_power\n15/05/2020;00:00:00;1.0\n")
    weather.write_text("DATE_TIME,PLANT_ID,AMBIENT_TEMPERATURE,IRRADIATION\n2020-05-15 00:00,2,10,0\n")
    with pytest.raises(ValueError, match="same single plant"):
        load_raw_datasets(solar, load, weather)
