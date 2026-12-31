from pathlib import Path
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preprocess_data import process_frames, load_raw_datasets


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


def test_plant_identity_mismatch(tmp_path):
    solar, load, weather = [tmp_path / name for name in ("solar.csv", "load.csv", "weather.csv")]
    solar.write_text("DATE_TIME,PLANT_ID,AC_POWER\n15-05-2020 00:00,1,0\n")
    load.write_text("Date;Time;Global_active_power\n15/05/2020;00:00:00;1.0\n")
    weather.write_text("DATE_TIME,PLANT_ID,AMBIENT_TEMPERATURE,IRRADIATION\n2020-05-15 00:00,2,10,0\n")
    with pytest.raises(ValueError, match="same single plant"):
        load_raw_datasets(solar, load, weather)
