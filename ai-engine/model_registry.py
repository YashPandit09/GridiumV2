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
import io
import re
import tempfile
from datetime import date
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time

import numpy as np
import torch

from aegis_env import AegisEnv, BASELINE_FEE, BASELINE_FEE_BPS, FEATURE_ORDER, FEE_MAX, FEE_MIN, NORMALIZATION_CONSTANTS
from ddpg_agent import Actor, DEVICE, STATE_DIM, action_to_fee, fee_to_bps, fee_to_pct

from aegis_env import SYNTHETIC_VERSION
from ddpg_agent import BATCH_SIZE
from policy_monitor import METRICS, WINDOW, training_seeds

PROBE = [0.2, 0.3, 0.1, 0.5, 0.421, 0.0421, 0.5]
MODEL_SCHEMA_VERSION = 2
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
    if (m_path.name == DEFAULT_MANIFEST_PATH.name or w_path.parent != m_path.parent
            or w_path == m_path or w_path.suffix != ".pth"):
        raise ValueError("Use separate candidate manifest and .pth files in one directory")
    w_path.parent.mkdir(parents=True, exist_ok=True)
    m_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save(actor.state_dict(), w_path)
    digest = _sha256_file(w_path)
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
    m_path.write_text(json.dumps(manifest, indent=2, allow_nan=False) + "\n", encoding="utf-8")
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


def _infer(actor, observation):
    with torch.inference_mode():
        return float(actor(torch.from_numpy(observation).unsqueeze(0).to(DEVICE)).item())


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
        self.fallback_count = 0
        self.worker = ThreadPoolExecutor(max_workers=1) if actor is not None else None
        self.inflight = None

    def warm(self):
        # Initialize device context off the decision path, on the serving thread.
        value = self.worker.submit(_infer, self.actor, np.array(PROBE, dtype=np.float32)).result(timeout=10)
        if not 0 <= value <= 1 or fee_to_bps(action_to_fee(value)) != self.manifest["validationResults"]["probeFeeBps"]:
            raise ValueError("probe_mismatch")
        return self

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
        self.fallback_count += 1
        self.fallback_events.append(event)
        if len(self.fallback_events) > 64:
            self.fallback_events.pop(0)
        self.last_decision = event
        return event

    def select_fee(self, obs: np.ndarray, *, simulated_delay_ms: float = 0.0, age_ms: float = 0.0,
                   enforce_deadline: bool = True) -> dict:
        """Select a fee fraction safely with input validation and optional live latency fallback."""
        start = time.perf_counter()
        if not 0 <= age_ms < 1500:
            return self._record_fallback("stale_observation", 0.0, [])
        try:
            arr = np.asarray(obs, dtype=np.float32)
        except (TypeError, ValueError, OverflowError):
            return self._record_fallback("invalid_features", 0.0, [])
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

        if (arr < self.low_bounds).any() or (arr > self.high_bounds).any():
            return self._record_fallback("feature_out_of_range", 0.0, clipped)
        if self.actor is None or self.policy_mode != "pretrained":
            return self._record_fallback(self.fallback_reason or "no_approved_model",
                                         (time.perf_counter() - start) * 1000, clipped)
        if not enforce_deadline:
            # Offline deterministic evaluation runs synchronously without wall-clock fallback drops.
            try:
                raw_out = _infer(self.actor, arr.copy())
            except Exception:
                return self._record_fallback("inference_failed", (time.perf_counter() - start) * 1000, clipped)
            elapsed_ms = (time.perf_counter() - start) * 1000.0 + simulated_delay_ms
        else:
            # Single writer. Never enqueue a backlog or use a late output on another step.
            if self.inflight is not None and not self.inflight.done():
                return self._record_fallback("inference_busy", 0.0, clipped)
            try:
                self.inflight = self.worker.submit(_infer, self.actor, arr.copy())
                remaining = self.latency_budget_ms / 1000 - (time.perf_counter() - start)
                raw_out = self.inflight.result(timeout=max(0, remaining))
            except TimeoutError:
                return self._record_fallback("inference_latency_exceeded", (time.perf_counter() - start) * 1000, clipped)
            except Exception:
                return self._record_fallback("inference_failed", (time.perf_counter() - start) * 1000, clipped)
            elapsed_ms = (time.perf_counter() - start) * 1000.0 + simulated_delay_ms
        if not np.isfinite(raw_out):
            return self._record_fallback("invalid_nonfinite_output", elapsed_ms, clipped)
        if not 0 <= raw_out <= 1:
            return self._record_fallback("invalid_action_range", elapsed_ms, clipped)
        if enforce_deadline and elapsed_ms > self.latency_budget_ms:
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
        mode = self.last_decision["mode"] if self.last_decision else self.policy_mode
        return {
            "policyMode": mode,
            "modelVersion": self.model_version if mode == "pretrained" else "baseline-134bps",
            "loadedModel": self.model_version if self.actor is not None else None,
            "fallbackReason": self.last_decision["reason"] if self.last_decision else self.fallback_reason,
            "featureOrder": list(FEATURE_ORDER),
            "actionUnits": ACTION_UNITS,
            "feeRangeBps": [10, 500],
            "baselineFeeBps": BASELINE_FEE_BPS,
            "latencyBudgetMs": self.latency_budget_ms,
            "onlineLearningEnabled": online_learning_enabled,
            "authority": "recommend_fee_only",
            "lastDecision": self.last_decision,
            "fallbackCount": self.fallback_count,
        }


def _validate(manifest):
    if type(manifest) is not dict:
        raise ValueError("invalid_manifest")
    for key, expected, label in (
        ("schemaVersion", MODEL_SCHEMA_VERSION, "schema_version"),
        ("inputDim", STATE_DIM, "input_dim"), ("outputDim", 1, "output_dim"),
        ("actionUnits", ACTION_UNITS, "action_units"),
        ("normalizationConstants", NORMALIZATION_CONSTANTS, "normalization"),
        ("featureOrder", FEATURE_ORDER, "feature_order"), ("feeRange", [FEE_MIN, FEE_MAX], "fee_range"),
    ):
        if type(manifest.get(key)) is not type(expected) or manifest[key] != expected:
            raise ValueError(f"incompatible_{label}: expected {expected}, got {manifest.get(key)}")
    v = manifest["validationResults"]
    seed = manifest["trainingSeed"]
    if (type(seed) is not int or not 0 <= seed < 2**32
            or not re.fullmatch(r"[a-f0-9]{7,40}", manifest["sourceRevision"])
            or not re.fullmatch(r"[\w.-]{1,100}", manifest["modelVersion"])
            or v["source"] not in ("synthetic", "csv")):
        raise ValueError("invalid_provenance")
    for key in ("episodes", "warmupSteps", "updateEvery", "updatesCompleted", "probeFeeBps"):
        if type(v[key]) is not int or v[key] <= 0:
            raise ValueError("invalid_validation_count")
    if (v["episodes"] > 100000 or v["warmupSteps"] < BATCH_SIZE or not 10 <= v["probeFeeBps"] <= 500
            or v["trainingSeeds"] != training_seeds(seed, v["episodes"])):
        raise ValueError("invalid_training_schedule")
    for key in ("finalCriticLoss", "finalActorLoss", "meanEpisodeReward", "elapsedSeconds", "flexibleFraction"):
        if type(v[key]) not in (float, int) or not np.isfinite(v[key]):
            raise ValueError("invalid_validation_result")
    if not 0 <= v["flexibleFraction"] <= 1 or v["elapsedSeconds"] < 0 or v["finalCriticLoss"] < 0:
        raise ValueError("invalid_validation_range")
    dates, hashes = v["dates"], v["dayHashes"]
    if v["source"] == "synthetic":
        if manifest["dataDigest"] != SYNTHETIC_VERSION or dates != [] or hashes != []:
            raise ValueError("invalid_synthetic_identity")
    elif (not dates or sorted(set(dates)) != dates or len(dates) != len(hashes)
          or any(date.fromisoformat(d).isoformat() != d for d in dates)
          or any(not re.fullmatch("[0-9a-f]{64}", h) for h in [manifest["dataDigest"], *hashes])):
        raise ValueError("invalid_csv_identity")
    if v["updatesCompleted"] != v["episodes"] * 48 * max(1, len(dates)) // v["updateEvery"]:
        raise ValueError("inconsistent_update_count")
    ref = v["reference"]
    if (ref["metrics"] != METRICS or ref["window"] != WINDOW or len(set(ref["seeds"])) != 4
            or not all(type(s) is int and s >= 0 for s in ref["seeds"])
            or set(ref["seeds"]) & set(v["trainingSeeds"])
            or not 2.5 <= ref["threshold"] <= 4
            or any(len(ref[k]) != len(METRICS) or not all(type(x) in (int, float) and np.isfinite(x)
                                                        for x in ref[k]) for k in ("mean", "scale"))
            or min(ref["scale"]) <= 0):
        raise ValueError("invalid_validation_reference")


def _read_candidate(path, expected_digest=None):
    raw = path.read_bytes()
    if expected_digest and hashlib.sha256(raw).hexdigest() != expected_digest:
        raise ValueError("manifest_checksum_mismatch")
    manifest = json.loads(raw)
    _validate(manifest)
    weights = (path.parent / manifest["weightsFile"]).resolve()
    if weights.parent != path.parent or weights.name != manifest["weightsFile"] or weights.suffix != ".pth":
        raise ValueError("weights_path_outside_store")
    if not weights.is_file():
        raise ValueError("weights_file_missing")
    payload = weights.read_bytes()
    if hashlib.sha256(payload).hexdigest() != manifest["weightsSha256"]:
        raise ValueError("weights_checksum_mismatch")
    # Deserialize the exact bytes verified above.
    state = torch.load(io.BytesIO(payload), map_location=DEVICE, weights_only=True)
    actor = Actor().to(DEVICE)
    actor.load_state_dict(state, strict=True)
    actor.eval()
    if any(not torch.isfinite(t).all() for t in actor.parameters()):
        raise ValueError("nonfinite_weights")
    with torch.inference_mode():
        value = actor(torch.tensor([PROBE], device=DEVICE, dtype=torch.float32)).item()
    if not 0 <= value <= 1 or fee_to_bps(action_to_fee(value)) != manifest["validationResults"]["probeFeeBps"]:
        raise ValueError("probe_mismatch")
    return actor, manifest, raw, payload


def verify_candidate(path):
    """Offline verification only. Does not create an approval record."""
    actor, manifest, _, _ = _read_candidate(Path(path).resolve())
    return PolicyController(actor=actor, policy_mode="pretrained", manifest=manifest,
                            model_version=manifest["modelVersion"]).warm()


def approve_candidate(candidate, expected_sha256, *, store=DEFAULT_STORE_DIR):
    """Explicit operator action. Keep prior verified releases available for rollback."""
    if not re.fullmatch("[0-9a-f]{64}", expected_sha256):
        raise ValueError("expected candidate SHA-256 required")
    _, manifest, raw, weights = _read_candidate(Path(candidate).resolve(), expected_sha256)
    root = Path(store).resolve()
    release = (root / "releases" / expected_sha256).resolve()
    if not release.is_relative_to(root):
        raise ValueError("outside_store")
    release.mkdir(parents=True, exist_ok=True)
    for name, data in (("manifest.json", raw), (manifest["weightsFile"], weights)):
        target = release / name
        if target.exists():
            if target.is_symlink() or target.read_bytes() != data:
                raise ValueError("release_conflict")
        else:
            with target.open("xb") as handle:
                handle.write(data)
    approval = root / DEFAULT_MANIFEST_PATH.name
    record = {"manifestSha256": expected_sha256, "modelVersion": manifest["modelVersion"],
              "dataDigest": manifest["dataDigest"]}
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as handle:
        handle.write(json.dumps(record).encode())
    Path(handle.name).replace(approval)
    return approval


def load_approved_policy(manifest_path=None, *, allowed_dir=None, latency_budget_ms=DEFAULT_LATENCY_BUDGET_MS):
    """Only the operator-owned approval pointer can select a release."""
    try:
        root = Path(allowed_dir or DEFAULT_STORE_DIR).resolve()
        pointer = Path(manifest_path or root / DEFAULT_MANIFEST_PATH.name).resolve()
        if not pointer.is_file():
            raise ValueError("manifest_missing")
        if pointer != root / DEFAULT_MANIFEST_PATH.name:
            raise ValueError("approval_outside_store")
        record = json.loads(pointer.read_bytes())
        digest = record["manifestSha256"]
        if not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError("invalid_approval_digest")
        path = (root / "releases" / digest / "manifest.json").resolve()
        if not path.is_relative_to(root):
            raise ValueError("manifest_outside_store")
        actor, manifest, _, _ = _read_candidate(path, digest)
        if any(record[key] != manifest[key] for key in ("modelVersion", "dataDigest")):
            raise ValueError("approval_mismatch")
        return PolicyController(actor=actor, policy_mode="pretrained", manifest=manifest,
                                model_version=manifest["modelVersion"], latency_budget_ms=latency_budget_ms).warm()
    except Exception as exc:
        reason = str(exc)[:180] if isinstance(exc, ValueError) else type(exc).__name__
        return PolicyController(fallback_reason=reason or "invalid_bundle", latency_budget_ms=latency_budget_ms)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Approve a reviewed local policy candidate by digest.")
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--sha256", required=True)
    args = parser.parse_args()
    print(approve_candidate(args.candidate, args.sha256))
