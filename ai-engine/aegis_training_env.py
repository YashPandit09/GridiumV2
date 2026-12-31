"""Unified CSV training environment wrapper (Phase 5).

Replaces the legacy 3-dimensional environment with the exact 7-dim Gymnasium
contract shared with AegisEnv and DDPGAgent.
"""
from pathlib import Path

import numpy as np

from aegis_env import AegisEnv, DEFAULT_CSV_PATH

LEGACY_STATE_DIM = 3


def build_legacy_3dim_obs(net_imbalance: float, aggregate_soc: float, spot_price: float) -> np.ndarray:
    """Retired 3-dim vector helper retained solely for compatibility rejection tests."""
    s_imbalance = np.clip(net_imbalance / 120.0, -1.0, 1.0)
    s_soc = aggregate_soc / 100.0
    s_price = np.clip(spot_price / 2.0, 0.0, 1.0)
    return np.array([s_imbalance, s_soc, s_price], dtype=np.float32)


class AegisGridEnv(AegisEnv):
    """Compatibility wrapper running the unified 7-dim AegisEnv in CSV mode."""

    def __init__(self, csv_path: str | Path | None = None, *,
                 day_start: int = 0,
                 day_count: int | None = None,
                 flexible_fraction: float = 0.30):
        default_local = Path(__file__).resolve().parent / "aegis_training_data.csv"
        resolved = Path(csv_path) if csv_path is not None else (
            default_local if default_local.exists() else DEFAULT_CSV_PATH
        )
        super().__init__(
            source="csv",
            csv_path=resolved,
            day_start=day_start,
            day_count=day_count,
            flexible_fraction=flexible_fraction,
        )
