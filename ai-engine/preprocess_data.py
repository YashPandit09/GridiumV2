"""Gridium 30-minute data sanitizer with provenance tracking and causal splits.

Supports either:
  - Raw local datasets (excluded from Git; see docs/data.md), aligned by local
    half-hour slot rather than naive positional slicing, and explicitly labeled
    as a synthetic combination when solar/weather and load date ranges differ.
  - Self-contained synthetic sample (`--sample`) using `fixtures/sample_day.csv`.
"""
import argparse
import hashlib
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
    """Use local calendar slots, assigning each source observation at most once."""
    sw = solar_weather.sort_index().copy()
    ld = load_series.sort_index().copy()
    sw.index = _ensure_tz(pd.DatetimeIndex(sw.index), tz_solar)
    # A naive wall clock cannot identify which occurrence of a repeated hour
    # it means. Never guess, shift or reuse those slots in a synthetic day.
    clock = pd.DatetimeIndex(ld.index)
    if clock.hasnans or not clock.tz_localize(None).is_unique:
        raise ValueError("Ambiguous or duplicate local half-hour")
    excluded = []
    if clock.tz is None:
        zoned = clock.tz_localize(tz_load, ambiguous="NaT", nonexistent="NaT")
        excluded = sorted(set(clock[zoned.isna()].date))
        if excluded:
            keep = ~np.isin(clock.date, excluded)
            ld = ld.loc[keep].copy()
            zoned = zoned[keep]
        ld.index = zoned
    else:
        ld.index = clock.tz_convert(tz_load)
    for frame in (sw, ld):
        if frame.empty or frame.index.hasnans or not frame.index.equals(frame.index.floor("30min")):
            raise ValueError("Expected nonempty half-hour observations")
        if not frame.index.tz_localize(None).is_unique:
            raise ValueError("Ambiguous or duplicate local half-hour")

    source_start, source_end = ld.index.min().isoformat(), ld.index.max().isoformat()
    # Reindex missing target intervals explicitly. A gap cannot shift later rows.
    target = pd.date_range(sw.index.min(), sw.index.max(), freq="30min")
    missing_intervals = len(target) - len(sw)
    sw = sw.reindex(target)
    if not target.tz_localize(None).is_unique:
        raise ValueError("Ambiguous local time in solar window")
    solar_days = list(dict.fromkeys(target.date))
    load_days = list(dict.fromkeys(ld.index.date))
    same_dates = not (solar_days[-1] < load_days[0] or load_days[-1] < solar_days[0])
    if same_dates:
        mapping = {day: day for day in solar_days}
        method = "exact_timestamp" if tz_solar == tz_load else "same_local_clock"
    else:
        # Skip partial boundary dates when assigning synthetic days. No modulo wrap.
        counts = ld.groupby(ld.index.date).size()
        full_days = [day for day in load_days if counts[day] == 48]
        if len(full_days) < len(solar_days):
            raise ValueError("Insufficient distinct load days for synthetic alignment")
        mapping = dict(zip(solar_days, full_days))
        method = "local_half_hour_slot"

    source_keys = pd.MultiIndex.from_arrays([ld.index.date, local_half_hour_slot(ld.index, tz_load)])
    wanted = pd.MultiIndex.from_arrays([[mapping[d] for d in target.date], local_half_hour_slot(target, tz_solar)])
    ld.index = source_keys
    aligned = ld.reindex(wanted)
    if any(group.isna().all() for _, group in aligned.groupby(level=0)):
        raise ValueError("Missing a complete load day. Refusing to reuse another day")
    sw["load_kw"] = aligned.to_numpy(dtype=np.float64)
    missing_slots = sorted(set(map(int, wanted.get_level_values(1)[aligned.isna()])))
    meta = {
        "excludedLoadClockDays": [d.isoformat() for d in excluded],
        "loadDayMapping": {str(k): str(v) for k, v in mapping.items()},
        "missingTargetIntervals": missing_intervals,
        "alignmentMethod": method,
        "syntheticCombination": not same_dates or tz_solar != tz_load,
        "timezoneAssumptions": {"solarWeather": tz_solar, "load": tz_load},
        "sourceDateRanges": {
            "solarWeather": [sw.index.min().isoformat(), sw.index.max().isoformat()] if len(sw) else None,
            "load": [source_start, source_end],
        },
        "missingLoadHalfHourSlots": missing_slots,
    }
    return sw, meta


def impute_causal(df: pd.DataFrame, *, allow_future_fill: bool = False) -> tuple[pd.DataFrame, dict]:
    """Impute missing values causally (forward-fill only; no future leakage by default)."""
    out = df.copy()
    missing_before = {col: int(out[col].isna().sum()) for col in NUMERIC_COLS if col in out.columns}
    out_cols = [col for col in NUMERIC_COLS if col in out.columns]
    if np.isinf(out[out_cols].to_numpy(dtype=float)).any():
        raise ValueError("Infinite sensor value")
    out["imputed"] = out[out_cols].isna().any(axis=1)
    out[out_cols] = out.groupby(out.index.date)[out_cols].ffill()
    after_ffill = {col: int(out[col].isna().sum()) for col in out_cols}
    ffill_counts = {col: missing_before[col] - after_ffill[col] for col in out_cols}

    bfill_counts = {col: 0 for col in out_cols}
    if allow_future_fill:
        out[out_cols] = out.groupby(out.index.date)[out_cols].bfill()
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
        "solar_max_kw": solar_max if solar_max > 0 else 1.0,
        "load_max_kw": load_max if load_max > 0 else 1.0,
        "irrad_max": irrad_max if irrad_max > 0 else 1.0,
        "temp_min_c": temp_min,
        "temp_max_c": temp_max,
    }


def apply_normalizers(df: pd.DataFrame, constants: dict) -> tuple[pd.DataFrame, dict]:
    """Apply pre-fitted constants and record any out-of-range clipping counts."""
    out = df.copy()
    temp_span = constants["temp_max_c"] - constants["temp_min_c"] or 1.0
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


def _raw_summary(raw, columns, minutes):
    """Audit missing source samples before resampling can hide a partial bin."""
    series = raw["timestamp"]
    if (series.isna().any() or not series.equals(series.dt.floor(f"{minutes}min"))
            or ("SOURCE_KEY" in raw and raw["SOURCE_KEY"].isna().any())):
        raise ValueError("Invalid source time or device identifier")
    keys = ["timestamp", "SOURCE_KEY"] if "SOURCE_KEY" in raw else ["timestamp"]
    if raw.duplicated(keys).any():
        raise ValueError("Duplicate source timestamp for the same device")
    if np.isinf(raw[columns].to_numpy(dtype=float)).any():
        raise ValueError("Infinite sensor value")
    devices = int(raw["SOURCE_KEY"].nunique()) if "SOURCE_KEY" in raw else 1
    bins = raw.set_index("timestamp")[columns].resample("30min").count()
    return {
        "rows": len(raw), "devices": devices, "intervalMinutes": minutes,
        "firstClock": series.min().isoformat(), "lastClock": series.max().isoformat(),
        "missingReadings": {c: int(raw[c].isna().sum()) for c in columns},
        "incompleteHalfHours": {c: int((bins[c] < devices * (30 // minutes)).sum()) for c in columns},
    }


def load_raw_datasets(solar_path: Path, load_path: Path, weather_path: Path):
    """Load the three external raw source files (excluded from Git)."""
    solar_raw = pd.read_csv(solar_path)
    solar_raw["timestamp"] = pd.to_datetime(solar_raw["DATE_TIME"], dayfirst=True)
    solar_agg = (
        solar_raw.groupby("timestamp")["AC_POWER"].sum(min_count=1).rename("solar_kw").sort_index()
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
    load_summary = _raw_summary(load_raw, ["Global_active_power"], 1)
    load_series = load_raw.drop(columns=["Date", "Time"]).set_index("timestamp").sort_index()["Global_active_power"]
    load_30 = resample_30min(load_series).rename("load_kw")

    weather_raw = pd.read_csv(weather_path)
    if "PLANT_ID" in solar_raw or "PLANT_ID" in weather_raw:
        solar_ids = set(solar_raw.get("PLANT_ID", []))
        weather_ids = set(weather_raw.get("PLANT_ID", []))
        if len(solar_ids) != 1 or solar_ids != weather_ids:
            raise ValueError("Solar generation and weather must identify the same single plant")
    weather_raw["timestamp"] = pd.to_datetime(weather_raw["DATE_TIME"])
    weather_agg = (
        weather_raw.groupby("timestamp")[["AMBIENT_TEMPERATURE", "IRRADIATION"]]
        .mean()
        .rename(columns={"AMBIENT_TEMPERATURE": "ambient_temp", "IRRADIATION": "irradiation"})
        .sort_index()
    )
    weather_30 = resample_30min(weather_agg)
    solar_weather = pd.concat([solar_30, weather_30], axis=1).sort_index()
    solar_weather.attrs["sourceQuality"] = {
        "solar": _raw_summary(solar_raw, ["AC_POWER"], 15),
        "weather": _raw_summary(weather_raw, ["AMBIENT_TEMPERATURE", "IRRADIATION"], 15),
        "load": load_summary,
    }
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
        "solar_norm", "load_norm", "irrad_norm", "temp_norm", "split", "imputed",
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
        "sourceQuality": solar_weather.attrs.get("sourceQuality", {}),
        "settlementEligible": False,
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

    sources = ({"sample": SAMPLE_PATH} if args.sample else
               {"solar": args.solar, "weather": args.weather, "load": args.load})
    outputs = {p.resolve() for p in (args.output, args.norm_output, args.report)}
    if len(outputs) != 3 or outputs.intersection(p.resolve() for p in (*sources.values(), SAMPLE_PATH)):
        parser.error("Use distinct outputs separate from every input")
    inputs = {}
    for role, path in sources.items():
        with path.open("rb") as stream:
            inputs[role] = {"sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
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
    report["inputMode"] = "synthetic_sample" if args.sample else "local_sources"
    report["inputManifest"] = inputs
    report["clockBasis"] = "explicit UTC sample" if args.sample else "assumed local clocks"
    report["redistributionNotice"] = (
        "Synthetic Gridium sample. No external input." if args.sample else
        "Private local inputs. No redistribution of inputs or merged outputs by this workflow."
    )
    report["intervalMinutes"] = 30
    report["solarAggregation"] = "sample_kW" if args.sample else "sum_inverters_then_mean_kW"
    for output in (args.output, args.norm_output, args.report):
        output.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(args.output)
    args.norm_output.write_text(json.dumps(report["normalizationConstants"], indent=2) + "\n", encoding="utf-8")
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(df)} rows to {args.output} (syntheticCombination={report['syntheticCombination']})")


if __name__ == "__main__":
    main()
