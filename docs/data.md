# Data provenance and quality policy (Phase 3)

No raw private or third-party datasets are committed to Git (`.gitignore` excludes `dataset/` and `ai-engine/aegis_training_data.csv`).

## Inherited external sources (optional local preprocessing)

| Source | Typical local path | Sampling | Units | Source window | Redistribution status |
|---|---|---|---|---|---|
| Solar generation (`Plant_1_Generation_Data.csv`) | `dataset/archive (4)/` | 15 min (summed across inverters, resampled to `30min`) | `kW` (`AC_POWER`) | May–June 2020 | External dataset (verify upstream Kaggle license before redistributing raw CSVs) |
| Weather (`Plant_1_Weather_Sensor_Data.csv`) | `dataset/archive (4)/` | 15 min (mean, resampled to `30min`) | `°C` (`AMBIENT_TEMPERATURE`), normalized irradiance (`IRRADIATION`) | May–June 2020 (paired with Solar Plant 1) | Same external source as Solar Plant 1 |
| Household load (`household_power_consumption.txt`) | `dataset/individual+household+electric+power+consumption/` | 1 min (mean, resampled to `30min`) | `kW` (`Global_active_power`) | Starting Dec 2006 (UCI Household Power Consumption) | External dataset (verify upstream UCI CC/attribution terms before redistributing) |

## Synthetic combination & alignment rules

- The inherited preprocessor previously paired **2020** solar/weather rows with an earlier **2006+** load slice **by row position**, ignoring clock time and silently cycling shorter inputs.
- [preprocess_data.py](../ai-engine/preprocess_data.py) now:
  1. Keeps solar and weather aligned to Plant 1's own timestamps.
  2. Uses the same local date and half-hour when the date ranges overlap. When disjoint, assigns one distinct 48-slot load day per solar day in chronological order. It marks this mapping as `syntheticCombination = true`, with `alignmentMethod = "local_half_hour_slot"`. A complete clock grid can still contain missing readings. A wholly missing matched load day, too few distinct days, duplicate wall-clock slots or conflicting plant IDs cause an error.
  3. Assumes `UTC` by default (`--tz-solar`, `--tz-load` configurable); local timezone offsets must be passed explicitly when processing local-clock exports.
  4. Records `loadDayMapping`, `sourceDateRanges`, `missingTargetIntervals`, and `missingLoadHalfHourSlots`. Those slot numbers identify times of day. Per-column counts and the row-level `imputed` flag identify missing readings.

## Missingness, causal imputation, clipping and splits

- **Missing data (causal mode):** Default `allow_future_fill=False` performs forward-fill (`ffill()`) within each local day and fills any unresolved leading NaNs with `0.0`. No future values (`bfill()`) are used in causal replay. An imputed row must never serve as a fresh reading for settlement. This pipeline prepares simulation data only. Counts are recorded in `imputation.missingBefore`, `forwardFilled`, and `fallbackZeroFilled`.
- **Physical clipping:** Negative `solar_kw`, `load_kw` and `irradiation` values are clipped to `0.0`; per-column counts are recorded in `physicalClipped`.
- **Day-level split before normalization:** `split_by_day()` partitions full calendar days (`train_fraction=0.7` default) into `train` and `eval` sets before calling `fit_normalizers(train_df)`. Normalizer bounds are fitted solely on training days; any `eval` values outside `[0, 1]` are clipped and counted in `normClipped.eval`.
- **Single-day sample:** When given a single calendar day (such as `fixtures/sample_day.csv`), `split_by_day()` flags `singleDayOnly: true` and returns an empty `eval` set rather than leaking hours from the same day.

## Self-contained synthetic sample

- [sample_day.csv](../fixtures/sample_day.csv) contains **48 synthetic UTC half-hour intervals** (`2000-01-01T00:00:00Z` to `23:30:00Z`) requiring no private data:
  - `solar_kw`: strictly `0.0` outside `06:00–18:00 UTC`, sinusoidal daytime peak.
  - `load_kw`: baseline plus morning (`08:00`) and evening (`19:00`) duck-curve peaks.
  - `irradiation` and `ambient_temp`: matching diurnal synthetic profiles.
- Run `python ai-engine/preprocess_data.py --sample --output <tmp.csv> --norm-output <norm.json> --report <report.json>` to exercise the pipeline offline.
