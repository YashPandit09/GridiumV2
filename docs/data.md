# Data provenance and quality policy (Phase 3)

No raw private or third-party datasets are committed to Git (`.gitignore` excludes `dataset/` and `ai-engine/aegis_training_data.csv`).

The [input manifest](../fixtures/input-manifest.json) separates public fixtures from optional local references. The replay uses seeded household and battery parameters. It consumes neither the synthetic sample CSV nor external observations.

## Inherited external sources (optional local preprocessing)

| Source | Typical local path | Sampling | Units | Source window | Redistribution status |
|---|---|---|---|---|---|
| Solar generation (`Plant_1_Generation_Data.csv`) | `dataset/archive (4)/` | 15 min (summed across inverters, resampled to `30min`) | `kW` (`AC_POWER`) | May–June 2020 | Local only, original authors retain copyright |
| Weather (`Plant_1_Weather_Sensor_Data.csv`) | `dataset/archive (4)/` | 15 min (mean, resampled to `30min`) | `°C` (`AMBIENT_TEMPERATURE`), source-scale irradiance (`IRRADIATION`) | May–June 2020 (paired with Solar Plant 1) | Same external source as Solar Plant 1 |
| Household load (`household_power_consumption.txt`) | `dataset/individual+household+electric+power+consumption/` | 1 min (mean, resampled to `30min`) | `kW` (`Global_active_power`) | Starting Dec 2006 (UCI Household Power Consumption) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), attribution required |

### Source review and reproducibility

- [Ani Kannal, Solar Power Generation Data](https://www.kaggle.com/datasets/anikannal/solar-power-generation-data) identifies Indian plants and marks the files as belonging to the original authors. The listing provides no explicit redistribution grant. Keep solar, weather and merged outputs local. The sensor scale is left as supplied before normalization.
- [G. Hebrail and A. Berard, Individual Household Electric Power Consumption (2006), UCI](https://archive.ics.uci.edu/dataset/235/individual+household+electric+power+consumption), [DOI](https://doi.org/10.24432/C58K54). UCI identifies a home in Sceaux, France and specifies CC BY 4.0. The local workflow averages minute readings, reassigns dates in synthetic scenarios, fills gaps and normalizes inputs. Any separately shared adaptation must credit the source, link the license and note the changes.
- The local filenames, fields, dates and coverage support the source mapping. The files lack explicit timezone offsets. Neither a publisher byte match nor original recorder settings are established. Each CLI report includes SHA-256 digests for the actual input bytes by role, without absolute paths. Column quality counts cover the full source window before date selection. A half-hour is incomplete when fewer valid samples are present than expected from the source cadence and device count, including partial boundary bins. Partial means still use available readings. The imputation flag applies when the resampled value is absent.
- The local check assumed `Asia/Kolkata` and `Europe/Paris` as regional wall clocks. Eight load dates containing nonexistent or repeated hours were excluded from possible matches. No missing hours were shifted. The selected 34 dates are distinct, with 23 training and 11 evaluation days. Run from the root with the optional local paths above and a private output folder.

```sh
python ai-engine/preprocess_data.py --tz-solar Asia/Kolkata --tz-load Europe/Paris --output reports/private/processed.csv --norm-output reports/private/constants.json --report reports/private/provenance.json
```

The CLI marks every output as ineligible for settlement. Custom input files require a separate source and rights review. Only synthetic inputs are required for the lab or CI.

## Synthetic combination & alignment rules

- The inherited preprocessor previously paired **2020** solar/weather rows with an earlier **2006+** load slice **by row position**, ignoring clock time and silently cycling shorter inputs.
- [preprocess_data.py](../ai-engine/preprocess_data.py) now:
  1. Keeps solar and weather aligned to Plant 1's own timestamps.
  2. Uses the same local date and half-hour when the date ranges overlap. When disjoint, assigns one distinct 48-slot load day per solar day in chronological order. It marks this mapping as `syntheticCombination = true`, with `alignmentMethod = "local_half_hour_slot"`. A complete clock grid can still contain missing readings. A wholly missing matched load day, too few distinct days, duplicate wall-clock slots or conflicting plant IDs cause an error.
  3. Uses UTC as a fallback assumption for naive input unless `--tz-solar` and `--tz-load` are specified. Mixed clock zones or disjoint dates always produce a synthetic combination. The supplied sample has explicit UTC timestamps.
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
