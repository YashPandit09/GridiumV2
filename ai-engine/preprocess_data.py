"""Gridium 30-minute data sanitizer with provenance tracking and causal splits.

Supports either:
  - Raw local datasets (excluded from Git; see docs/data.md), aligned by local
    half-hour slot rather than naive positional slicing, and explicitly labeled
    as a synthetic combination when solar/weather and load date ranges differ.
  - Self-contained synthetic sample (`--sample`) using `fixtures/sample_day.csv`.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent

SOLAR_PATH = PROJECT_ROOT / "dataset" / "archive (4)" / "Plant_1_Generation_Data.csv"
LOAD_PATH = (
    PROJECT_ROOT
    / "dataset"
    / "individual+household+electric+power+consumption"
    / "household_power_consumption.txt"
)
WEATHER_PATH = PROJECT_ROOT / "dataset" / "archive (4)" / "Plant_1_Weather_Sensor_Data.csv"
SAMPLE_PATH = PROJECT_ROOT / "fixtures" / "sample_day.csv"
OUTPUT_PATH = SCRIPT_DIR / "aegis_training_data.csv"
NORM_PATH = SCRIPT_DIR / "norm_constants.json"
REPORT_PATH = SCRIPT_DIR / "data_provenance.json"

NUMERIC_COLS = ("solar_kw", "load_kw", "irradiation", "ambient_temp")
DEFAULT_TZ = "UTC"


def _ensure_tz(index: pd.DatetimeIndex, tz_name: str) -> pd.DatetimeIndex:
    if index.tz is None:
        return index.tz_localize(tz_name)
    return index.tz_convert(tz_name)


def resample_30min(frame_or_series):
    """Resample onto strict 30-minute boundaries using mean aggregation."""
    return frame_or_series.resample("30min").mean()


def local_half_hour_slot(index: pd.DatetimeIndex, tz_name: str = DEFAULT_TZ) -> np.ndarray:
    """Return local half-hour slot in 0..47 for each timestamp."""
    local = _ensure_tz(index, tz_name)
    return (local.hour * 2 + local.minute // 30).to_numpy(dtype=np.int64)


def align_by_local_half_hour(
    solar_weather: pd.DataFrame,
    load_series: pd.Series,
    *,
    tz_solar: str = DEFAULT_TZ,
    tz_load: str = DEFAULT_TZ,
) -> tuple[pd.DataFrame, dict]:
    """Align solar/weather rows with load observations by local half-hour slot.

    When solar and load timelines do not match date-for-date, load values are
    cycled *within each matching half-hour slot* (never shifted across time of
    day) and the result is flagged as `synthetic_combination = True`.
    """
    sw = solar_weather.sort_index().copy()
    ld = load_series.sort_index().copy()
    sw.index = _ensure_tz(pd.DatetimeIndex(sw.index), tz_solar)
    ld.index = _ensure_tz(pd.DatetimeIndex(ld.index), tz_load)

    same_dates = (
        len(sw) == len(ld)
        and sw.index.min() == ld.index.min()
        and sw.index.max() == ld.index.max()
        and (sw.index == ld.index).all()
    )

    if same_dates:
        aligned_load = ld.to_numpy(dtype=np.float64)
        method = "exact_timestamp"
        missing_slots = []
    else:
        sw_slots = local_half_hour_slot(sw.index, tz_solar)
        ld_slots = local_half_hour_slot(ld.index, tz_load)
        buckets: dict[int, np.ndarray] = {}
        for slot in range(48):
            vals = ld.to_numpy(dtype=np.float64)[ld_slots == slot]
            if len(vals) > 0:
                buckets[slot] = vals
        cursors = {slot: 0 for slot in buckets}
        aligned_load = np.full(len(sw), np.nan, dtype=np.float64)
        missing_slots = sorted({int(s) for s in sw_slots if int(s) not in buckets})
        for idx, slot in enumerate(sw_slots):
            s = int(slot)
            if s in buckets:
                arr = buckets[s]
                aligned_load[idx] = arr[cursors[s] % len(arr)]
                cursors[s] += 1
        method = "local_half_hour_slot"

    sw["load_kw"] = aligned_load
    meta = {
        "alignmentMethod": method,
        "syntheticCombination": not same_dates,
        "timezoneAssumptions": {"solarWeather": tz_solar, "load": tz_load},
        "sourceDateRanges": {
            "solarWeather": [sw.index.min().isoformat(), sw.index.max().isoformat()] if len(sw) else None,
            "load": [ld.index.min().isoformat(), ld.index.max().isoformat()] if len(ld) else None,
        },
        "missingLoadHalfHourSlots": missing_slots,
    }
    return sw, meta


def impute_causal(df: pd.DataFrame, *, allow_future_fill: bool = False) -> tuple[pd.DataFrame, dict]:
    """Impute missing values causally (forward-fill only; no future leakage by default)."""
    out = df.copy()
    missing_before = {col: int(out[col].isna().sum()) for col in NUMERIC_COLS if col in out.columns}
    out_cols = [col for col in NUMERIC_COLS if col in out.columns]
    out[out_cols] = out[out_cols].ffill()
    after_ffill = {col: int(out[col].isna().sum()) for col in out_cols}
    ffill_counts = {col: missing_before[col] - after_ffill[col] for col in out_cols}

    bfill_counts = {col: 0 for col in out_cols}
    if allow_future_fill:
        out[out_cols] = out[out_cols].bfill()
        after_bfill = {col: int(out[col].isna().sum()) for col in out_cols}
        bfill_counts = {col: after_ffill[col] - after_bfill[col] for col in out_cols}
        remaining = after_bfill
    else:
        remaining = after_ffill

    out[out_cols] = out[out_cols].fillna(0.0)
    report = {
        "allowFutureFill": allow_future_fill,
        "missingBefore": missing_before,
        "forwardFilled": ffill_counts,
        "backFilled": bfill_counts,
        "fallbackZeroFilled": remaining,
        "missingAfter": {col: int(out[col].isna().sum()) for col in out_cols},
    }
    return out, report


def clip_physical_bounds(df: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Clip non-negative physical quantities and count adjustments."""
    out = df.copy()
    clipped = {}
    for col in ("solar_kw", "load_kw", "irradiation"):
        if col in out.columns:
            clipped[col] = int((out[col] < 0.0).sum())
            out[col] = out[col].clip(lower=0.0)
    return out, clipped


def split_by_day(df: pd.DataFrame, train_fraction: float = 0.7) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    """Split time-series strictly by calendar day to prevent intraday leakage."""
    if not 0.0 < train_fraction < 1.0:
        raise ValueError("train_fraction must be between 0 and 1")
    dates = pd.Index(sorted(df.index.normalize().unique()))
    if len(dates) < 2:
        return (
            df.copy(),
            df.iloc[0:0].copy(),
            {
                "trainDays": [d.date().isoformat() for d in dates],
                "evalDays": [],
                "singleDayOnly": True,
            },
        )
    split_idx = max(1, min(len(dates) - 1, int(np.floor(len(dates) * train_fraction))))
    train_days = set(dates[:split_idx])
    train_mask = df.index.normalize().isin(train_days)
    train_df = df.loc[train_mask].copy()
    eval_df = df.loc[~train_mask].copy()
    return (
        train_df,
        eval_df,
        {
            "trainDays": [d.date().isoformat() for d in dates[:split_idx]],
            "evalDays": [d.date().isoformat() for d in dates[split_idx:]],
            "singleDayOnly": False,
        },
    )


def fit_normalizers(train_df: pd.DataFrame) -> dict:
    """Fit min-max normalization constants solely on the training split."""
    solar_max = float(train_df["solar_kw"].max()) if len(train_df) else 1.0
    load_max = float(train_df["load_kw"].max()) if len(train_df) else 1.0
    irrad_max = float(train_df["irradiation"].max()) if len(train_df) else 1.0
    temp_min = float(train_df["ambient_temp"].min()) if len(train_df) else 0.0
    temp_max = float(train_df["ambient_temp"].max()) if len(train_df) else 1.0
    return {
        "solar_max_kw": round(solar_max if solar_max > 0 else 1.0, 4),
        "load_max_kw": round(load_max if load_max > 0 else 1.0, 4),
        "irrad_max": round(irrad_max if irrad_max > 0 else 1.0, 6),
        "temp_min_c": round(temp_min, 4),
        "temp_max_c": round(temp_max, 4),
    }


def apply_normalizers(df: pd.DataFrame, constants: dict) -> tuple[pd.DataFrame, dict]:
    """Apply pre-fitted constants and record any out-of-range clipping counts."""
    out = df.copy()
    temp_span = max(constants["temp_max_c"] - constants["temp_min_c"], 1.0)
    raw_norms = {
        "solar_norm": out["solar_kw"] / constants["solar_max_kw"],
        "load_norm": out["load_kw"] / constants["load_max_kw"],
        "irrad_norm": out["irradiation"] / constants["irrad_max"],
        "temp_norm": (out["ambient_temp"] - constants["temp_min_c"]) / temp_span,
    }
    clipped = {}
    for col, values in raw_norms.items():
        clipped[col] = int(((values < 0.0) | (values > 1.0)).sum())
        out[col] = values.clip(0.0, 1.0)
    return out, clipped


def load_raw_datasets(solar_path: Path, load_path: Path, weather_path: Path):
    """Load the three external raw source files (excluded from Git)."""
    solar_raw = pd.read_csv(solar_path)
    solar_raw["timestamp"] = pd.to_datetime(solar_raw["DATE_TIME"], dayfirst=True)
    solar_agg = (
        solar_raw.groupby("timestamp")["AC_POWER"].sum().rename("solar_kw").sort_index()
    )
    solar_30 = resample_30min(solar_agg)

    load_raw = pd.read_csv(
        load_path,
        sep=";",
        na_values=["?"],
        usecols=["Date", "Time", "Global_active_power"],
        dtype={"Global_active_power": "float32"},
        low_memory=False,
    )
    load_raw["timestamp"] = pd.to_datetime(
        load_raw["Date"] + " " + load_raw["Time"],
        format="%d/%m/%Y %H:%M:%S",
    )
    load_series = load_raw.drop(columns=["Date", "Time"]).set_index("timestamp").sort_index()["Global_active_power"]
    load_30 = resample_30min(load_series).rename("load_kw")

    weather_raw = pd.read_csv(weather_path)
    weather_raw["timestamp"] = pd.to_datetime(weather_raw["DATE_TIME"])
    weather_agg = (
        weather_raw.groupby("timestamp")[["AMBIENT_TEMPERATURE", "IRRADIATION"]]
        .mean()
        .rename(columns={"AMBIENT_TEMPERATURE": "ambient_temp", "IRRADIATION": "irradiation"})
        .sort_index()
    )
    weather_30 = resample_30min(weather_agg)
    solar_weather = pd.concat([solar_30, weather_30], axis=1).sort_index()
    solar_weather = solar_weather.loc[solar_weather.index.notnull()]
    return solar_weather, load_30


def process_frames(
    solar_weather: pd.DataFrame,
    load_series: pd.Series,
    *,
    tz_solar: str = DEFAULT_TZ,
    tz_load: str = DEFAULT_TZ,
    train_fraction: float = 0.7,
    allow_future_fill: bool = False,
) -> tuple[pd.DataFrame, dict]:
    """Run full provenance-tracked preprocessing pipeline and return normalized frame + report."""
    merged, align_meta = align_by_local_half_hour(
        solar_weather, load_series, tz_solar=tz_solar, tz_load=tz_load
    )
    imputed, impute_meta = impute_causal(merged, allow_future_fill=allow_future_fill)
    bounded, clip_meta = clip_physical_bounds(imputed)
    train_df, eval_df, split_meta = split_by_day(bounded, train_fraction=train_fraction)
    constants = fit_normalizers(train_df)

    train_norm, train_clip = apply_normalizers(train_df, constants)
    train_norm["split"] = "train"
    if len(eval_df):
        eval_norm, eval_clip = apply_normalizers(eval_df, constants)
        eval_norm["split"] = "eval"
        combined = pd.concat([train_norm, eval_norm], axis=0).sort_index()
    else:
        eval_clip = {k: 0 for k in train_clip}
        combined = train_norm

    col_order = [
        "solar_kw", "load_kw", "irradiation", "ambient_temp",
        "solar_norm", "load_norm", "irrad_norm", "temp_norm", "split",
    ]
    combined = combined[col_order]
    combined.index.name = "timestamp"

    report = {
        **align_meta,
        "imputation": impute_meta,
        "physicalClipped": clip_meta,
        "split": split_meta,
        "normalizationConstants": constants,
        "normClipped": {"train": train_clip, "eval": eval_clip},
        "rowCount": int(len(combined)),
        "redistributionNotice": "Verify upstream dataset licenses before redistributing raw CSVs; keep raw files out of Git.",
    }
    return combined, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", action="store_true", help="process fixtures/sample_day.csv")
    parser.add_argument("--solar", type=Path, default=SOLAR_PATH)
    parser.add_argument("--load", type=Path, default=LOAD_PATH)
    parser.add_argument("--weather", type=Path, default=WEATHER_PATH)
    parser.add_argument("--output", type=Path, default=OUTPUT_PATH)
    parser.add_argument("--norm-output", type=Path, default=NORM_PATH)
    parser.add_argument("--report", type=Path, default=REPORT_PATH)
    parser.add_argument("--train-fraction", type=float, default=0.7)
    parser.add_argument("--tz-solar", default=DEFAULT_TZ)
    parser.add_argument("--tz-load", default=DEFAULT_TZ)
    args = parser.parse_args()

    if args.sample:
        sample = pd.read_csv(SAMPLE_PATH, parse_dates=["timestamp"]).set_index("timestamp").sort_index()
        solar_weather = sample[["solar_kw", "irradiation", "ambient_temp"]]
        load_series = sample["load_kw"]
    else:
        solar_weather, load_series = load_raw_datasets(args.solar, args.load, args.weather)

    df, report = process_frames(
        solar_weather,
        load_series,
        tz_solar=args.tz_solar,
        tz_load=args.tz_load,
        train_fraction=args.train_fraction,
        allow_future_fill=False,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(args.output)
    args.norm_output.write_text(json.dumps(report["normalizationConstants"], indent=2) + "\n", encoding="utf-8")
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(df)} rows to {args.output} (syntheticCombination={report['syntheticCombination']})")


if __name__ == "__main__":
    main()
