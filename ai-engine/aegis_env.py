"""
aegis_env.py — Custom Gymnasium Environment for AegisGrid
==========================================================
AegisEnv wraps AegisGridPhysics into a proper gym.Env with:

  State Space  : 7-dim Box float32
    [0] grid_load_norm         — total load / 150 kW
    [1] generation_norm        — total generation / 150 kW
    [2] imbalance_norm         — (gen − load) / 150 kW  ∈ [-1, 1]
    [3] energy_reserve_norm    — AMM x reserve / 10000 kWh
    [4] stable_reserve_norm    — AMM y reserve / 1000 USDC
    [5] price_norm             — spot price / 2.0 USDC/kWh  ∈ [0, 1]
    [6] battery_soc_norm       — aggregate SoC / 100  ∈ [0, 1]

  Action Space : Box(1,) float32  →  swap_fee ∈ [0.001, 0.05]  (0.1% – 5.0%)

  Reward Function:
    R_t = (w1 * grid_balance) − (w2 * energy_waste) − (w3 * price_volatility)
    w1=1.0, w2=0.5, w3=0.3

Chaos Injection (callable at any time via FastAPI):
  simulate_cloud_cover()      — solar −40% for 1 episode step
  simulate_peak_demand()      — load  +60% for 1 episode step
  inject_malicious_actor()    — random node under-reports generation
  simulate_delivery_failure() — random node flagged for slashing
"""

import csv
import io
from datetime import datetime, timedelta
import hashlib
from pathlib import Path

import gymnasium as gym
from gymnasium import spaces
import numpy as np

from dispatch import DEFAULT_FLEXIBLE_FRACTION, clear_household_dispatch, default_household_accounts
from market import (
    ENERGY_SCALE,
    FEE_BPS_MAX,
    FEE_BPS_MIN,
    INITIAL_ENERGY_WH,
    INITIAL_STABLE_MINOR,
    STABLE_SCALE,
    SimulatedMarket,
)
from physics import AegisGridPhysics


# ── Reward weights (from SDD §3.1.4) ─────────────────────────────────────────
W1 = 1.0   # GridBalance  (maximise zero-imbalance)
W2 = 0.5   # EnergyWaste  (penalise excess generation unabsorbed)
W3 = 0.3   # PriceVolatility (penalise erratic fee / price swings)

# ── Normalisation ceilings ────────────────────────────────────────────────────
MAX_KW            = 150.0    # 15 nodes × 10 kW peak  →  generous ceiling
MAX_ENERGY_RES    = 10_000.0
MAX_STABLE_RES    = 1_000.0
MAX_PRICE         = 2.0      # USDC / kWh

# ── AMM initial reserves ──────────────────────────────────────────────────────
ENERGY_INIT  = 5_000.0
STABLE_INIT  = 421.0

# ── Action bounds → swap fee ──────────────────────────────────────────────────
FEE_MIN = 0.001   # 0.1%
FEE_MAX = 0.05    # 5.0%
BASELINE_FEE = 0.0134
BASELINE_FEE_BPS = 134

FEATURE_ORDER = [
    "grid_load_norm",
    "generation_norm",
    "imbalance_norm",
    "energy_reserve_norm",
    "stable_reserve_norm",
    "price_norm",
    "battery_soc_norm",
]
NORMALIZATION_CONSTANTS = {
    "max_kw": MAX_KW,
    "max_energy_res": MAX_ENERGY_RES,
    "max_stable_res": MAX_STABLE_RES,
    "max_price": MAX_PRICE,
    "soc_max": 100.0,
}

# ── Episode length ────────────────────────────────────────────────────────────
MAX_STEPS = 48    # 48 × 30min = 24h per episode
DEFAULT_CSV_PATH = Path(__file__).resolve().parents[1] / "fixtures" / "sample_day.csv"


SYNTHETIC_VERSION = "synthetic-v3.1"


def read_days(csv_path, day_start, day_count, split):
    """Use only complete chronological days from one declared partition."""
    raw = Path(csv_path).read_bytes()
    reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig")))
    if split not in ("train", "eval") or day_start < 0 or (day_count is not None and day_count < 1):
        raise ValueError("Invalid CSV partition or slice")
    if not {"timestamp", "solar_kw", "load_kw"}.issubset(reader.fieldnames or []):
        raise ValueError("Expected timestamp and physical solar_kw/load_kw columns")
    profiles = []
    previous = None
    seen_eval = False
    for i, row in enumerate(reader):
        stamp = datetime.fromisoformat(row["timestamp"])
        if (stamp.tzinfo is None or stamp.second or stamp.microsecond
                or stamp.hour * 60 + stamp.minute != (i % MAX_STEPS) * 30
                or (previous and (stamp - previous != timedelta(minutes=30)
                                  or stamp.utcoffset() != previous.utcoffset()))):
            raise ValueError("Expected consecutive timezone-aware half hours from midnight")
        previous = stamp
        # The bundled one-day fixture has no split and is training-only.
        part = row.get("split", "train" if Path(csv_path).resolve() == DEFAULT_CSV_PATH else None)
        if part not in ("train", "eval") or (part == "train" and seen_eval):
            raise ValueError("Expected ordered train and eval split labels")
        seen_eval |= part == "eval"
        if i % MAX_STEPS == 0:
            day_split = part
        if day_split != part:
            raise ValueError("Split inside a day")
        if part != split:
            continue
        imputed = row.get("imputed", "false").lower() not in ("0", "false")
        pair = (float(row["solar_kw"]), float(row["load_kw"]))
        if not np.isfinite(pair).all() or min(pair) < 0:
            raise ValueError("CSV profile values must be finite and nonnegative")
        if i % MAX_STEPS == 0:
            profiles.append((stamp.date().isoformat(), [], []))
        profiles[-1][1].append(pair)
        profiles[-1][2].append(imputed)
    end = day_start + day_count if day_count else len(profiles)
    if (not previous or previous.hour != 23 or previous.minute != 30
            or day_start >= end or end > len(profiles)):
        raise ValueError("Requested complete CSV days unavailable")
    chosen = profiles[day_start:end]
    if any(any(flags) for _, _, flags in chosen):
        raise ValueError("Imputed profile cannot be used for policy evidence")
    dates = [date for date, _, _ in chosen]
    hashes = [hashlib.sha256(np.asarray(day, dtype="<f8").tobytes()).hexdigest() for _, day, _ in chosen]
    return ([pair for _, day, _ in chosen for pair in day],
            hashlib.sha256(raw).hexdigest(), dates, hashes)


def load_csv_profile(csv_path, *, day_start=0, day_count=None, split="train"):
    return read_days(csv_path, day_start, day_count, split)[:2]


class AegisEnv(gym.Env):
    """
    Custom Gymnasium environment for the AegisGrid microgrid protocol.

    This class bridges the AegisGridPhysics model into a standardized RL 
    interface. It implements a 7-dimensional observation space (load, gen, 
    imbalance, reserves, price, SoC) and a 1-dimensional action space 
    (swap fee).

    State Schema:
        [0:1] Load/Gen (kW normalized)
        [2]   Imbalance (normalized surplus/deficit)
        [3:4] AMM Reserves (x, y)
        [5]   Spot Price
        [6]   Microgrid aggregate SoC
    """

    metadata = {"render_modes": []}

    # ── Spaces ────────────────────────────────────────────────────────────────
    observation_space = spaces.Box(
        low  = np.array([ 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 0.0], dtype=np.float32),
        high = np.array([ 1.0, 1.0,  1.0, 1.0, 1.0, 1.0, 1.0], dtype=np.float32),
    )
    action_space = spaces.Box(
        low  = np.float32(FEE_MIN),
        high = np.float32(FEE_MAX),
        shape=(1,),
        dtype=np.float32,
    )

    def __init__(self, *,
                 source: str = "synthetic",
                 csv_path: str | Path | None = None,
                 split: str = "train",
                 day_start: int = 0,
                 day_count: int | None = None,
                 flexible_fraction: float = DEFAULT_FLEXIBLE_FRACTION,
                 wtp_micro_per_kwh: list[int] | None = None,
                 wta_micro_per_kwh: list[int] | None = None):
        super().__init__()
        if source not in ("synthetic", "csv"):
            raise ValueError(f"Unsupported data source: {source}")
        self.source = source
        self.csv_path = Path(csv_path) if csv_path is not None else DEFAULT_CSV_PATH
        self._external_profile: list[tuple[float, float]] | None = None
        self.dates, self.day_hashes = [], []
        if self.source == "csv":
            self._external_profile, self.data_digest, self.dates, self.day_hashes = read_days(
                self.csv_path, day_start, day_count, split
            )
            self.max_steps = len(self._external_profile)
        else:
            self.data_digest = SYNTHETIC_VERSION
            self.max_steps = MAX_STEPS
        self.flexible_fraction = flexible_fraction
        self.wtp_micro_per_kwh = wtp_micro_per_kwh
        self.wta_micro_per_kwh = wta_micro_per_kwh
        self.physics        = AegisGridPhysics(num_nodes=15, external_profile=self._external_profile)
        self.market         = SimulatedMarket(
            run_id="env",
            energy_wh=INITIAL_ENERGY_WH,
            stable_minor=INITIAL_STABLE_MINOR,
            initial_accounts=default_household_accounts(16),
        )
        if self.market.available():
            self._amm_x = self.market.energy_wh / ENERGY_SCALE
            self._amm_y = self.market.stable_minor / STABLE_SCALE
        self._step_count    = 0
        self._prev_price    = round(self._amm_y / self._amm_x, 6)
        self._current_state = np.zeros(7, dtype=np.float32)
        self._market_step   = 0
        self.last_truth: dict | None = None
        self.last_dispatch: dict | None = None

        # Chaos state flags (set by chaos methods, consumed in step)
        self._chaos_queue: list[str] = []

    # ═══════════════════════════════════════════════════════════════════════════
    # CHAOS INJECTION METHODS  (spec §3.1.5)
    # ═══════════════════════════════════════════════════════════════════════════

    def simulate_cloud_cover(self):
        """Reduce solar generation by 40% — persists until reset_chaos()."""
        self.physics.inject_chaos("cloud_cover")

    def simulate_peak_demand(self):
        """Spike grid load by 60% — persists until reset_chaos()."""
        self.physics.inject_chaos("peak_demand")

    def inject_malicious_actor(self):
        """Flag a random node as a malicious low-reporter."""
        self.physics.inject_chaos("malicious_actor")

    def simulate_delivery_failure(self):
        """Force a slashing event on a random node next step."""
        self.physics.inject_chaos("delivery_fail")

    def reset_chaos(self):
        """Clear all active chaos modifiers."""
        self.physics.reset_chaos()

    # ═══════════════════════════════════════════════════════════════════════════
    # GYMNASIUM API
    # ═══════════════════════════════════════════════════════════════════════════

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        run_id = (options or {}).get("run_id", self.market.run_id)
        preserve_market = bool((options or {}).get("preserve_market", False))
        if not preserve_market and self.market.pending:
            raise RuntimeError("Resolve orders before resetting physics")
        self.physics        = AegisGridPhysics(num_nodes=15, seed=seed, external_profile=self._external_profile)
        if not preserve_market:
            self.market.reset(
                run_id=run_id,
                energy_wh=INITIAL_ENERGY_WH,
                stable_minor=INITIAL_STABLE_MINOR,
                initial_accounts=default_household_accounts(16),
            )
            self._market_step = 0
        if self.market.available():
            self._amm_x = self.market.energy_wh / ENERGY_SCALE
            self._amm_y = self.market.stable_minor / STABLE_SCALE
        self._step_count    = 0
        self._prev_price    = round(self._amm_y / self._amm_x, 6)
        self.last_truth     = None
        self.last_dispatch  = None
        # Return initial observation without advancing time, batteries, or RNG streams.
        obs = self._make_obs_from_dict(self.physics.observe(
            swap_fee=BASELINE_FEE, energy_reserve=self._amm_x, stable_reserve=self._amm_y
        ))
        self._current_state = obs
        return obs, {"source": self.source, "dataDigest": self.data_digest, "maxSteps": self.max_steps}

    def refresh_market_observation(self):
        # A manual fill between ticks affects the next decision, never the
        # immutable record already published for the preceding interval.
        self._amm_x = self.market.energy_wh / ENERGY_SCALE
        self._amm_y = self.market.stable_minor / STABLE_SCALE
        self._current_state = self._current_state.copy()
        self._current_state[3:6] = np.clip(
            [self._amm_x / MAX_ENERGY_RES, self._amm_y / MAX_STABLE_RES,
             self.market.spot_price / MAX_PRICE], 0, 1)
        return self._current_state

    def step(self, action):
        # Clamp action to valid fee fraction [0.001, 0.05] -> integer basis points [10, 500].
        _a = float(np.asarray(action).flat[0])
        if not np.isfinite(_a):
            _a = 0.0134
        swap_fee = float(np.clip(_a, FEE_MIN, FEE_MAX))
        fee_bps = int(np.clip(round(swap_fee * 10_000), FEE_BPS_MIN, FEE_BPS_MAX))
        swap_fee = fee_bps / 10_000.0

        # Freeze exogenous physics first using exact current AMM reserves.
        raw = self.physics.step(
            swap_fee=swap_fee,
            energy_reserve=self._amm_x,
            stable_reserve=self._amm_y,
        )

        # Clear fee-responsive household bids/offers against the simulated AMM once.
        dispatch_step = self._market_step + 1
        dispatch = clear_household_dispatch(
            raw["truth"],
            self.market,
            fee_bps,
            step=dispatch_step,
            flexible_fraction=self.flexible_fraction,
            wtp_micro_per_kwh=self.wtp_micro_per_kwh,
            wta_micro_per_kwh=self.wta_micro_per_kwh,
        )

        # Freeze at the last trusted balances on an integrity failure.
        if self.market.available():
            self._amm_x = self.market.energy_wh / ENERGY_SCALE
            self._amm_y = self.market.stable_minor / STABLE_SCALE
        raw["energyReserve"] = self._amm_x
        raw["stableReserve"] = self._amm_y
        raw["price"] = round(self._amm_y / self._amm_x, 6)
        raw["swapFee"] = swap_fee
        raw["feeBps"] = fee_bps
        raw["energyWh"] = round(self._amm_x * ENERGY_SCALE)
        raw["stableMinor"] = round(self._amm_y * STABLE_SCALE)

        obs = self._make_obs_from_dict(raw)
        reward, reward_terms = self._compute_reward_with_terms(raw, dispatch)

        self._step_count += 1
        self._market_step += 1
        terminated = self._step_count >= self.max_steps
        truncated  = False

        self.last_truth = raw["truth"]
        self.last_dispatch = dispatch
        info = {
            "physicsVersion": raw["physicsVersion"],
            "hour": raw["hour"],
            "nodes": [node.copy() for node in raw["nodes"]],
            "gridLoad":      raw["gridLoad"],
            "generation":    raw["generation"],
            "gridImbalance": raw["gridImbalance"],
            "energyReserve": self._amm_x,
            "stableReserve": self._amm_y,
            "energyWh":      raw["energyWh"],
            "stableMinor":   raw["stableMinor"],
            "price":         raw["price"],
            "swapFee":       swap_fee,
            "feeBps":        fee_bps,
            "reward":        reward,
            "rewardTerms":   reward_terms,
            "slashEvents":   raw.get("slashEvents", []),
            "settlementMode": "simulated" if self.market.available() else "unavailable",
            "truth":         raw["truth"],
            "dispatch":      dispatch,
        }

        self._current_state = obs
        self._prev_price    = raw["price"]
        return obs, reward, terminated, truncated, info

    # ═══════════════════════════════════════════════════════════════════════════
    # REWARD FUNCTION   R_t = (w1·GridBalance) − (w2·EnergyWaste) − (w3·PriceVol)
    # ═══════════════════════════════════════════════════════════════════════════

    def _compute_reward_with_terms(self, raw: dict, dispatch: dict) -> tuple[float, dict]:
        """Compute reward from post-dispatch unmet energy, waste, and price volatility."""
        req_kwh = max(raw["truth"]["requested_load_kwh"], 1e-6)
        gen_kwh = max(raw["truth"]["generation_kwh"], 1.0)
        unmet_frac = min(1.0, dispatch["unmetAfterMarketKwh"] / req_kwh)
        waste_frac = min(1.0, dispatch["spillAfterMarketKwh"] / gen_kwh)
        price = raw["price"]
        price_volatility = min(1.0, abs(price - self._prev_price) / max(self._prev_price, 1e-6))

        grid_balance = max(0.0, 1.0 - unmet_frac)
        reward = round(float((W1 * grid_balance) - (W2 * waste_frac) - (W3 * price_volatility)), 4)
        terms = {
            "gridBalance": round(grid_balance, 6),
            "unmetAfterMarketKwh": round(dispatch["unmetAfterMarketKwh"], 6),
            "spillAfterMarketKwh": round(dispatch["spillAfterMarketKwh"], 6),
            "wastePenalty": round(W2 * waste_frac, 6),
            "priceVolatilityPenalty": round(W3 * price_volatility, 6),
            "fillsExecuted": dispatch["fillsExecuted"],
        }
        return reward, terms

    def _compute_reward(self, raw: dict, swap_fee: float) -> float:
        del swap_fee
        dummy_dispatch = {
            "unmetAfterMarketKwh": raw["truth"]["unserved_kwh"] if "truth" in raw else max(0.0, -raw["gridImbalance"]) * 0.5,
            "spillAfterMarketKwh": raw["truth"]["spill_kwh"] if "truth" in raw else max(0.0, raw["gridImbalance"]) * 0.5,
            "fillsExecuted": 0,
        }
        reward, _ = self._compute_reward_with_terms(raw, dummy_dispatch)
        return reward

    # ═══════════════════════════════════════════════════════════════════════════
    # OBSERVATION BUILDER
    # ═══════════════════════════════════════════════════════════════════════════

    def _make_obs_from_dict(self, raw: dict) -> np.ndarray:
        """
        Normalise raw physics output into the 7-dim state vector.
        All values clamped to observation_space bounds.
        """
        total_load    = raw["gridLoad"]
        generation    = raw["generation"]
        imbalance     = raw["gridImbalance"]
        energy_res    = raw["energyReserve"]
        stable_res    = raw["stableReserve"]
        price         = raw["price"]

        # Aggregate SoC across all 15 nodes
        nodes = raw["nodes"]
        agg_soc = sum(n["battery_soc"] for n in nodes) / len(nodes)

        obs = np.array([
            float(np.clip(total_load  / MAX_KW,         0.0, 1.0)),             # [0]
            float(np.clip(generation  / MAX_KW,         0.0, 1.0)),             # [1]
            float(np.clip(imbalance   / MAX_KW,        -1.0, 1.0)),             # [2]
            float(np.clip(energy_res  / MAX_ENERGY_RES, 0.0, 1.0)),             # [3]
            float(np.clip(stable_res  / MAX_STABLE_RES, 0.0, 1.0)),             # [4]
            float(np.clip(price       / MAX_PRICE,       0.0, 1.0)),             # [5]
            float(np.clip(agg_soc     / 100.0,           0.0, 1.0)),             # [6]
        ], dtype=np.float32)
        return obs

    # ═══════════════════════════════════════════════════════════════════════════
    # UTILITY
    # ═══════════════════════════════════════════════════════════════════════════

    def get_state_dict(self) -> dict:
        """Return the current observation as a labelled dict for the API."""
        s = self._current_state
        return {
            "grid_load_norm":      float(s[0]),
            "generation_norm":     float(s[1]),
            "imbalance_norm":      float(s[2]),
            "energy_reserve_norm": float(s[3]),
            "stable_reserve_norm": float(s[4]),
            "price_norm":          float(s[5]),
            "battery_soc_norm":    float(s[6]),
        }

    def render(self):  # not required for API use
        pass


# ── Standalone smoke-test ─────────────────────────────────────────────────────
if __name__ == "__main__":
    import gymnasium as gym
    print("=== AegisEnv Smoke Test ===")
    env = AegisEnv()
    obs, info = env.reset()
    print(f"Initial obs (7-dim): {obs}")

    env.simulate_cloud_cover()
    print("→ Cloud cover injected")

    for i in range(5):
        action = env.action_space.sample()
        obs, reward, terminated, truncated, info = env.step(action)
        print(f"  step {i+1} | fee={action[0]*100:.2f}% | imbalance={info['gridImbalance']:.2f}kW | reward={reward}")

    env.reset_chaos()
    env.simulate_peak_demand()
    print("→ Peak demand injected")
    obs, reward, terminated, truncated, info = env.step(np.array([0.03]))
    print(f"  Peak step | fee=3.00% | load={info['gridLoad']:.1f}kW | reward={reward}")
    print("=== PASS ===")
