# Energy model and accounting convention (`physicsVersion = "3.1"`)

This document defines the physical energy balance implemented in [physics.py](../ai-engine/physics.py) and tested against [energy-cases.json](../fixtures/energy-cases.json).

## Units and interval convention

- Power inputs (`gen_kw`, `load_kw`, `max_charge_kw`, `max_discharge_kw`) are in **kW**.
- Each simulation interval spans `interval_hours = 0.5` hours (**30 minutes**), so `energy_kwh = power_kw * 0.5`.
- Nighttime solar generation (at or before `06:00` and at or after `18:00`) is **strictly `0.0 kW`** with no stochastic noise added in darkness.
- Every interval's energy balance is checked **before rounding** with a numerical tolerance of **`1e-6 kWh` (`0.000001 kWh`)**. Integer token conservation is deferred to Phases 4 and 10.

## Bus-side conservation equations

Per household `i` and for the neighborhood aggregate (with `line_loss_kwh = 0.0` in the initial neighborhood model):

```text
generation_kwh + imported_kwh + discharge_kwh
  = served_load_kwh + exported_kwh + charge_kwh + spill_kwh (+ line_loss_kwh)
```

Battery state update (conversion loss is counted **only once**):

```text
new_stored_kwh = old_stored_kwh + charge_kwh * eta_charge - discharge_kwh / eta_discharge
charge_loss_kwh    = charge_kwh * (1 - eta_charge)
discharge_loss_kwh = discharge_kwh * (1 / eta_discharge - 1)
```

- `charge_kwh` and `discharge_kwh` are **bus-side** quantities.
- Defaults for the 15-household simulation: `battery_capacity_kwh = 13.5`, `eta_charge = 0.9`, `eta_discharge = 0.9`, `max_charge_kw = 5.0`, `max_discharge_kw = 5.0`, `min_soc_pct = 0.0`, `max_soc_pct = 100.0`, `initial_soc_pct = 50.0`.
- Gross imbalance (`true_generation_kw - true_load_kw`, diagnostic kW) is tracked **separately** from post-dispatch unmet demand (`unserved_kwh = requested_load_kwh - served_load_kwh`).

## Dispatch order and neighbor transfers

1. **Direct self-consumption:** `min(generation_kwh, requested_load_kwh)`.
2. **Local battery:** Surplus charges own battery up to `max_charge_kw * 0.5` and storage headroom (`room_kwh / eta_charge`). Deficit discharges own battery up to `max_discharge_kw * 0.5` and usable stored energy (`avail_stored * eta_discharge`).
3. **Internal neighbor exchange:** Remaining surplus matches remaining deficit in ascending node-index order (`0..N-1`). Each transfer adds `internal_export_kwh` on the sender and `internal_import_kwh` on the receiver; they cancel identically at the neighborhood level (`line_loss_kwh = 0.0`, net external transfer `0.0 kWh`).
4. **External transfer or spill/unserved:** If `allow_grid_export=False` (default), residual surplus is recorded as `spill_kwh`. If `allow_grid_import=False` (default), residual deficit is recorded as `unserved_kwh`.

## Simulated truth vs reported readings

- Four independent NumPy `SeedSequence` streams drive `household`, `solar`, `load`, and `event` sampling. Injecting `malicious_actor` or `delivery_fail` draws only from the `event` stream and never perturbs household specs, solar noise, or load noise.
- `malicious_actor` (or `set_reported_generation()`) changes only **reported** meter values (`current_gen` / `generationKW`). Physical `true_gen_kw`, battery SoC, and energy conservation remain untouched.
- `info["truth"]` and `env.last_truth` hold unrounded physical truth for evaluators and tests. `ai-engine/main.py` strips `"truth"` before publishing public `tick.v1` payloads.
- `AegisEnv.reset(seed=...)` calls `physics.observe()` at `hour = 0.0` without consuming an unrecorded half-hour.

## Verify a saved day

From `ai-engine`, run the following read-only check.

```sh
python -c "import json, pathlib, scenarios; print(scenarios.verify_day_balance(json.loads(pathlib.Path('../fixtures/day.json').read_text())))"
```

The verifier first derives each power total from household values. It reconciles unrounded physical and reported values separately. It also checks the displayed figures against rounded meter readings. The absolute numeric tolerance is 0.000001 in the field's own units. Disabled external flows must be exactly zero. The checks compare each battery with the preceding interval and verify diagnostics against recomputed errors. A separate replay then uses the declared seed, configuration and event list to check actual dispatch, delivery order and household readings. A balanced ledger can still fail this check.

The verifier checks the supplied scenario for internal consistency. It cannot establish who authored it. A different seed with a fully regenerated coherent scenario is a different valid experiment. Use the model revision corresponding to the fixture for historical checks. The validation changes in `fe0d4bc` leave the physical output of 3.1 unchanged.

## Version history and exclusions

- **v3.1 (review)** checks daylight explicitly before adding noise. This removes spurious generation from the floating-point sine at sunset. The seed-42 fixture was regenerated. The [previous v3.0 fixture](https://github.com/YashPandit09/GridiumV2/blob/b018954/fixtures/day.json) remains available. Invalid readings and unsupported nonzero line losses raise errors. The replay verifier recomputes transfers, losses, bus balances, bounds and storage continuity from the unrounded ledger.
- **v3.0 (Phase 3):** Bus-side kWh accounting (`kW * 0.5`), explicit efficiencies and rate limits, internal neighbor matching, seeded independent RNG streams, non-consuming `reset()`, truth/reported separation, and frozen `fixtures/day.json`.
- **Deferred:** Battery aging/degradation is deferred until licensed cycling and capacity calibration data exist. Economic fee-responsive dispatch belongs to Phase 4.
