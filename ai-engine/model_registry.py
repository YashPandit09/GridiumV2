"""Approved model bundle verification and safe fallback controller (Phase 5 companion).

Follows NIST AI RMF artifact controls:
- Candidate checkpoints are verified against a separately approved manifest JSON
  (SHA-256 digest, schema version, feature order, input dimension, action units,
  and controlled store containment).
- Rejected bundles, nonfinite features, or latency budget overruns visibly fall
  back to the fixed 134 bps (0.0134) baseline policy without mutating balances.
- The policy recommends a fee only; it cannot authorize orders or override holds.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch

from aegis_env import AegisEnv, BASELINE_FEE, BASELINE_FEE_BPS, FEATURE_ORDER, FEE_MAX, FEE_MIN, NORMALIZATION_CONSTANTS
from ddpg_agent import Actor, DEVICE, STATE_DIM, action_to_fee, fee_to_bps, fee_to_pct

MODEL_SCHEMA_VERSION = 1
ACTION_UNITS = "fee_fraction"
DEFAULT_STORE_DIR = Path(__file__).resolve().parent / "models"
DEFAULT_MANIFEST_PATH = DEFAULT_STORE_DIR / "approved-manifest.json"
DEFAULT_LATENCY_BUDGET_MS = 20.0


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _git_revision() -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=Path(__file__).resolve().parents[1],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        )
        return out.strip()
    except Exception:
        return "unknown"


def save_bundle(
    actor: Actor,
    weights_path: str | Path,
    manifest_path: str | Path,
    *,
    model_version: str,
    training_seed: int,
    data_digest: str,
    validation_results: dict | None = None,
    source_revision: str | None = None,
) -> dict:
    """Save actor weights and write a matching manifest JSON inside the store."""
    w_path = Path(weights_path).resolve()
    m_path = Path(manifest_path).resolve()
    w_path.parent.mkdir(parents=True, exist_ok=True)
    m_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(actor.state_dict(), w_path)
    digest = _sha256_file(w_path)
    try:
        rel_weights = str(w_path.relative_to(m_path.parent))
    except ValueError:
        rel_weights = w_path.name
    manifest = {
        "schemaVersion": MODEL_SCHEMA_VERSION,
        "modelVersion": model_version,
        "inputDim": int(actor.net[0].in_features),
        "outputDim": int(actor.net[-2].out_features),
        "featureOrder": list(FEATURE_ORDER),
        "normalizationConstants": dict(NORMALIZATION_CONSTANTS),
        "actionUnits": ACTION_UNITS,
        "feeRange": [FEE_MIN, FEE_MAX],
        "trainingSeed": int(training_seed),
        "dataDigest": data_digest,
        "sourceRevision": source_revision or _git_revision(),
        "weightsFile": rel_weights,
        "weightsSha256": digest,
        "validationResults": validation_results or {},
    }
    m_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def drift_summary(
    recent_obs: np.ndarray,
    ref_mean: np.ndarray,
    ref_std: np.ndarray,
    *,
    z_threshold: float = 2.5,
) -> dict:
    """Compare recent observation distribution against validation reference stats."""
    obs = np.asarray(recent_obs, dtype=np.float64)
    if obs.ndim == 1:
        obs = obs.reshape(1, -1)
    if obs.shape[1] != STATE_DIM or not np.isfinite(obs).all():
        return {"ok": False, "reason": "invalid_observation_window", "flaggedFeatures": []}
    mean = np.asarray(ref_mean, dtype=np.float64)
    std = np.maximum(np.asarray(ref_std, dtype=np.float64), 1e-4)
    z_scores = np.abs(obs.mean(axis=0) - mean) / std
    flagged = [
        {"feature": FEATURE_ORDER[i], "zScore": round(float(z_scores[i]), 3)}
        for i in range(STATE_DIM)
        if z_scores[i] > z_threshold
    ]
    return {
        "ok": True,
        "zThreshold": z_threshold,
        "driftDetected": len(flagged) > 0,
        "flaggedFeatures": flagged,
    }


class PolicyController:
    """Serves an approved Actor bundle or falls back cleanly to 134 bps baseline."""

    def __init__(
        self,
        *,
        actor: Actor | None = None,
        policy_mode: str = "fallback_baseline",
        model_version: str = "baseline-134bps",
        fallback_reason: str | None = None,
        manifest: dict | None = None,
        latency_budget_ms: float = DEFAULT_LATENCY_BUDGET_MS,
    ):
        self.actor = actor
        self.policy_mode = policy_mode
        self.model_version = model_version
        self.fallback_reason = fallback_reason
        self.manifest = manifest
        self.latency_budget_ms = float(latency_budget_ms)
        self.low_bounds = AegisEnv.observation_space.low
        self.high_bounds = AegisEnv.observation_space.high
        self.last_decision: dict | None = None
        self.fallback_events: list[dict] = []

    def _record_fallback(self, reason: str, latency_ms: float, clipped_features: list[str]) -> dict:
        event = {
            "mode": "fallback_baseline",
            "reason": reason,
            "feeFraction": BASELINE_FEE,
            "feePct": fee_to_pct(BASELINE_FEE),
            "feeBps": BASELINE_FEE_BPS,
            "latencyMs": round(latency_ms, 3),
            "clippedFeatures": clipped_features,
        }
        self.fallback_events.append(event)
        if len(self.fallback_events) > 64:
            self.fallback_events.pop(0)
        self.last_decision = event
        return event

    def select_fee(self, obs: np.ndarray, *, simulated_delay_ms: float = 0.0) -> dict:
        """Select a fee fraction safely with input validation and latency fallback."""
        start = time.perf_counter()
        arr = np.asarray(obs, dtype=np.float32)
        if arr.shape != (STATE_DIM,):
            return self._record_fallback(
                f"invalid_feature_shape: expected ({STATE_DIM},), got {arr.shape}",
                (time.perf_counter() - start) * 1000.0 + simulated_delay_ms,
                [],
            )
        if not np.isfinite(arr).all():
            return self._record_fallback(
                "invalid_nonfinite_feature",
                (time.perf_counter() - start) * 1000.0 + simulated_delay_ms,
                [],
            )
        clipped = [
            FEATURE_ORDER[i]
            for i in range(STATE_DIM)
            if arr[i] <= self.low_bounds[i] or arr[i] >= self.high_bounds[i]
        ]

        if self.actor is None or self.policy_mode != "pretrained":
            elapsed = (time.perf_counter() - start) * 1000.0 + simulated_delay_ms
            decision = {
                "mode": "fallback_baseline",
                "reason": self.fallback_reason or "no_approved_model",
                "feeFraction": BASELINE_FEE,
                "feePct": fee_to_pct(BASELINE_FEE),
                "feeBps": BASELINE_FEE_BPS,
                "latencyMs": round(elapsed, 3),
                "clippedFeatures": clipped,
            }
            self.last_decision = decision
            return decision

        t = torch.from_numpy(arr).unsqueeze(0).to(DEVICE)
        with torch.no_grad():
            raw_out = float(self.actor(t).item())
        elapsed_ms = (time.perf_counter() - start) * 1000.0 + simulated_delay_ms
        if not np.isfinite(raw_out):
            return self._record_fallback("invalid_nonfinite_output", elapsed_ms, clipped)
        if elapsed_ms > self.latency_budget_ms:
            return self._record_fallback("inference_latency_exceeded", elapsed_ms, clipped)

        fee_fraction = action_to_fee(raw_out)
        fee_bps = fee_to_bps(fee_fraction)
        snapped_fraction = fee_bps / 10_000.0
        decision = {
            "mode": "pretrained",
            "reason": None,
            "feeFraction": snapped_fraction,
            "feePct": fee_bps / 100.0,
            "feeBps": fee_bps,
            "latencyMs": round(elapsed_ms, 3),
            "clippedFeatures": clipped,
        }
        self.last_decision = decision
        return decision

    def status(self, *, online_learning_enabled: bool = False) -> dict:
        return {
            "policyMode": self.policy_mode,
            "modelVersion": self.model_version,
            "fallbackReason": self.fallback_reason,
            "featureOrder": list(FEATURE_ORDER),
            "actionUnits": ACTION_UNITS,
            "feeRangeBps": [10, 500],
            "baselineFeeBps": BASELINE_FEE_BPS,
            "latencyBudgetMs": self.latency_budget_ms,
            "onlineLearningEnabled": online_learning_enabled,
            "authority": "recommend_fee_only",
            "lastDecision": self.last_decision,
            "fallbackCount": len(self.fallback_events),
        }


def load_approved_policy(
    manifest_path: str | Path | None = None,
    *,
    allowed_dir: str | Path | None = None,
    latency_budget_ms: float = DEFAULT_LATENCY_BUDGET_MS,
) -> PolicyController:
    """Validate manifest + weights from a controlled store; fallback visibly on any error."""
    m_path = Path(manifest_path) if manifest_path is not None else DEFAULT_MANIFEST_PATH
    store_root = Path(allowed_dir).resolve() if allowed_dir is not None else m_path.resolve().parent

    def _fallback(reason: str) -> PolicyController:
        return PolicyController(
            actor=None,
            policy_mode="fallback_baseline",
            model_version="baseline-134bps",
            fallback_reason=reason,
            latency_budget_ms=latency_budget_ms,
        )

    if not m_path.exists():
        return _fallback("manifest_missing")
    try:
        manifest = json.loads(m_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return _fallback(f"manifest_invalid_json: {exc}")

    if manifest.get("schemaVersion") != MODEL_SCHEMA_VERSION:
        return _fallback(f"incompatible_schema_version: {manifest.get('schemaVersion')}")
    if manifest.get("actionUnits") != ACTION_UNITS:
        return _fallback(f"incompatible_action_units: {manifest.get('actionUnits')}")
    if manifest.get("featureOrder") != FEATURE_ORDER:
        return _fallback("incompatible_feature_order")
    if manifest.get("inputDim") != STATE_DIM:
        return _fallback(f"incompatible_input_dim: expected {STATE_DIM}, got {manifest.get('inputDim')}")
    if manifest.get("outputDim") != 1:
        return _fallback(f"incompatible_output_dim: {manifest.get('outputDim')}")

    rel_weights = manifest.get("weightsFile")
    if not isinstance(rel_weights, str) or not rel_weights:
        return _fallback("missing_weights_file")
    weights_path = (m_path.resolve().parent / rel_weights).resolve()
    try:
        weights_path.relative_to(store_root)
    except ValueError:
        return _fallback("weights_path_outside_store")
    if not weights_path.exists():
        return _fallback("weights_file_missing")

    expected_hash = manifest.get("weightsSha256")
    if not isinstance(expected_hash, str) or _sha256_file(weights_path) != expected_hash:
        return _fallback("weights_checksum_mismatch")

    try:
        state_dict = torch.load(weights_path, map_location=DEVICE, weights_only=True)
        actor = Actor().to(DEVICE)
        actor.load_state_dict(state_dict)
        actor.eval()
    except Exception as exc:
        return _fallback(f"incompatible_weights: {exc}")

    return PolicyController(
        actor=actor,
        policy_mode="pretrained",
        model_version=str(manifest.get("modelVersion", "approved-ddpg")),
        fallback_reason=None,
        manifest=manifest,
        latency_budget_ms=latency_budget_ms,
    )
