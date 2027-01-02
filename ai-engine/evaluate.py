"""Held-out 3-policy comparison evaluator (Phase 5).

Compares on identical exogenous scenarios with exploration and learning disabled:
  1. fixed_134bps : constant baseline 0.0134 (1.34% / 134 bps)
  2. rule_based   : frozen imbalance rule (50 bps deficit, 300 bps surplus, 134 bps nominal)
  3. ddpg         : approved bundle loaded via model_registry (visibly falls back if rejected)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import hashlib

import numpy as np

from aegis_env import AegisEnv, BASELINE_FEE, FEATURE_ORDER, FEE_MAX, FEE_MIN
from model_registry import DEFAULT_MANIFEST_PATH, PolicyController, load_approved_policy

DEFAULT_OUTPUT_PATH = Path(__file__).resolve().parents[1] / "reports" / "policy-comparison.json"


def _rule_based_fee(obs: np.ndarray) -> float:
    imbalance_norm = float(obs[2])
    if imbalance_norm < -0.05:
        return 0.0050  # 50 bps: ease deficit trades
    if imbalance_norm > 0.05:
        return 0.0300  # 300 bps: slow surplus drain
    return BASELINE_FEE


def run_policy_episode(
    env: AegisEnv,
    policy_name: str,
    controller: PolicyController,
    *,
    seed: int,
    inject_chaos: bool = True,
    scenario: str | None = None,
    enforce_deadline: bool = True,
) -> dict:
    if scenario is None:
        scenario = "combined" if inject_chaos else "ordinary"
    if scenario not in ("ordinary", "cloud", "peak", "combined"):
        raise ValueError("Unknown evaluation environment")
    obs, _ = env.reset(seed=seed)
    expected_energy = env.market.energy_wh
    expected_stable = env.market.stable_minor
    steps: list[dict] = []
    totals = {
        "totalReward": 0.0,
        "unmetAfterMarketKwh": 0.0,
        "spillAfterMarketKwh": 0.0,
        "priceVolatilityPenalty": 0.0,
        "fillsExecuted": 0,
        "feeBpsSum": 0,
    }
    step_idx = 0
    while True:
        if scenario in ("cloud", "combined") and step_idx == 18:
            env.simulate_cloud_cover()
        if scenario in ("peak", "combined") and step_idx == 31:
            env.simulate_peak_demand()
        if policy_name == "fixed_134bps":
            fee = BASELINE_FEE
            mode = "baseline"
            reason = None
        elif policy_name == "rule_based":
            fee = _rule_based_fee(obs)
            mode = "rule_based"
            reason = None
        else:
            decision = controller.select_fee(obs, enforce_deadline=enforce_deadline)
            fee = decision["feeFraction"]
            mode = decision["mode"]
            reason = decision["reason"]

        fee = float(np.clip(fee, FEE_MIN, FEE_MAX))
        next_obs, reward, terminated, truncated, info = env.step(np.array([fee], dtype=np.float32))
        terms = info["rewardTerms"]
        transfers = []
        for fill in info["dispatch"]["fills"]:
            buy = fill["side"] == "stable_to_energy"
            energy = -fill["amountOut"] if buy else fill["amountIn"]
            stable = fill["amountIn"] if buy else -fill["amountOut"]
            expected_energy += energy
            expected_stable += stable
            transfers.append([fill["nodeId"], energy, stable, fill["feeAmount"]])
        if (expected_energy, expected_stable) != (info["energyWh"], info["stableMinor"]):
            raise ValueError("Pool accounting mismatch")
        totals["totalReward"] += float(reward)
        totals["unmetAfterMarketKwh"] += float(terms["unmetAfterMarketKwh"])
        totals["spillAfterMarketKwh"] += float(terms["spillAfterMarketKwh"])
        totals["priceVolatilityPenalty"] += float(terms["priceVolatilityPenalty"])
        totals["fillsExecuted"] += int(terms["fillsExecuted"])
        totals["feeBpsSum"] += int(info["feeBps"])
        steps.append({
            "generationKW": info["truth"]["generation_kwh"] * 2,
            "loadKW": info["truth"]["requested_load_kwh"] * 2,
            "energyWh": info["energyWh"], "stableMinor": info["stableMinor"],
            "actualK": str(env.market.k), "expectedK": str(expected_energy * expected_stable),
            "transfers": transfers,
            "scenarioSha256": "sha256:" + hashlib.sha256(json.dumps(info["truth"], sort_keys=True).encode()).hexdigest(),
            "latencyMs": decision["latencyMs"] if policy_name == "ddpg" else None,
            "terms": terms,
            "physicalUnservedKwh": info["dispatch"]["physicalUnservedKwh"],
            "physicalSpillKwh": info["dispatch"]["physicalSpillKwh"],
            "step": step_idx + 1,
            "hour": info["hour"],
            "inputs": {FEATURE_ORDER[i]: round(float(obs[i]), 5) for i in range(len(FEATURE_ORDER))},
            "selectedFeeFraction": info["swapFee"],
            "selectedFeeBps": info["feeBps"],
            "mode": mode,
            "fallbackReason": reason,
            "reward": reward,
            "unmetAfterMarketKwh": terms["unmetAfterMarketKwh"],
            "spillAfterMarketKwh": terms["spillAfterMarketKwh"],
            "priceVolatilityPenalty": terms["priceVolatilityPenalty"],
            "fillsExecuted": terms["fillsExecuted"],
        })
        obs = next_obs
        step_idx += 1
        if terminated or truncated:
            break

    return {
        "seed": seed,
        "stepsCount": step_idx,
        "totalReward": round(totals["totalReward"], 4),
        "unmetAfterMarketKwh": round(totals["unmetAfterMarketKwh"], 4),
        "spillAfterMarketKwh": round(totals["spillAfterMarketKwh"], 4),
        "priceVolatilityPenalty": round(totals["priceVolatilityPenalty"], 4),
        "meanFeeBps": round(totals["feeBpsSum"] / max(step_idx, 1), 2),
        "fillsExecuted": totals["fillsExecuted"],
        "fallbackCount": sum(r["mode"] == "fallback_baseline" for r in steps),
        "trace": steps,
    }


def evaluate_policies(
    *,
    seeds: list[int] | None = None,
    source: str = "synthetic",
    data_path: str | Path | None = None,
    day_start: int = 0,
    day_count: int | None = None,
    flexible_fraction: float = 0.30,
    manifest_path: str | Path | None = None,
    output_path: str | Path | None = None,
    include_traces: bool = True,
    allowed_dir: str | Path | None = None,
    enforce_deadline: bool = True,
) -> dict:
    held_out = seeds if seeds is not None else [100, 101, 102]
    if not held_out or len(set(held_out)) != len(held_out) or any(type(s) is not int or s < 0 for s in held_out):
        raise ValueError("Expected distinct nonnegative scenario seeds")
    controller = load_approved_policy(manifest_path, allowed_dir=allowed_dir)
    env = AegisEnv(source=source, csv_path=data_path, split="eval", day_start=day_start,
                   day_count=day_count, flexible_fraction=flexible_fraction)
    if controller.manifest:
        v = controller.manifest["validationResults"]
        if v["source"] != source:
            raise ValueError("Model and evaluation source mismatch")
        if set(held_out) & set(v["trainingSeeds"] + v["reference"]["seeds"]):
            raise ValueError("Evaluation overlaps training or validation seeds")
        if source == "csv" and (min(env.dates) <= max(v["dates"]) or set(env.day_hashes) & set(v["dayHashes"])):
            raise ValueError("Evaluation requires later, distinct days")
    scenarios = {}
    policy_names = ["fixed_134bps", "rule_based", "ddpg"]
    policies: dict[str, dict] = {}

    for name in policy_names:
        episodes = []
        for s in held_out:
            ep = run_policy_episode(env, name, controller, seed=s, enforce_deadline=enforce_deadline)
            digests = [r["scenarioSha256"] for r in ep["trace"]]
            if scenarios.setdefault(s, digests) != digests:
                raise RuntimeError("Exogenous scenarios diverged")
            if not include_traces:
                ep = {k: v for k, v in ep.items() if k != "trace"}
            episodes.append(ep)
        policies[name] = {
            "policyMode": (
                "baseline" if name == "fixed_134bps"
                else "rule_based" if name == "rule_based"
                else controller.policy_mode
            ),
            "modelVersion": controller.model_version if name == "ddpg" else name,
            "fallbackReason": controller.fallback_reason if name == "ddpg" else None,
            "meanTotalReward": round(float(np.mean([e["totalReward"] for e in episodes])), 4),
            "meanUnmetAfterMarketKwh": round(float(np.mean([e["unmetAfterMarketKwh"] for e in episodes])), 4),
            "meanSpillAfterMarketKwh": round(float(np.mean([e["spillAfterMarketKwh"] for e in episodes])), 4),
            "meanPriceVolatilityPenalty": round(float(np.mean([e["priceVolatilityPenalty"] for e in episodes])), 4),
            "meanFeeBps": round(float(np.mean([e["meanFeeBps"] for e in episodes])), 2),
            "fallbackCount": sum(e["fallbackCount"] for e in episodes),
            "totalFillsExecuted": sum(e["fillsExecuted"] for e in episodes),
            "episodes": episodes,
        }

    artifact = {
        "schemaVersion": 1,
        "source": source,
        "heldOutSeeds": held_out,
        "dates": env.dates,
        "dataDigest": "sha256:" + env.data_digest if source == "csv" else env.data_digest,
        "weightsSha256": "sha256:" + controller.manifest["weightsSha256"] if controller.manifest else None,
        "flexibleFraction": flexible_fraction,
        "explorationDisabled": True,
        "updatesDisabled": True,
        "deadlineEnforced": enforce_deadline,
        "constraints": {
            "feeRangeBps": [10, 500],
            "authority": "recommend_fee_only",
            "note": "Held-out comparison is illustrative; formal improvement claims wait for Phase 14.",
        },
        "policies": policies,
    }
    if output_path is not None:
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(artifact, allow_nan=False, indent=2) + "\n", encoding="utf-8")
    return artifact


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate fixed, rule-based, and DDPG policies.")
    parser.add_argument("--source", choices=["synthetic", "csv"], default="synthetic")
    parser.add_argument("--data", type=str, default=None)
    parser.add_argument("--seeds", type=int, nargs="+", default=[100, 101, 102])
    parser.add_argument("--manifest", type=str, default=str(DEFAULT_MANIFEST_PATH))
    parser.add_argument("--output", type=str, default=str(DEFAULT_OUTPUT_PATH))
    args = parser.parse_args()
    artifact = evaluate_policies(
        seeds=args.seeds,
        source=args.source,
        data_path=args.data,
        manifest_path=args.manifest,
        output_path=args.output,
    )
    for name, data in artifact["policies"].items():
        print(
            f"{name}: mode={data['policyMode']} reward={data['meanTotalReward']} "
            f"unmet={data['meanUnmetAfterMarketKwh']}kWh spill={data['meanSpillAfterMarketKwh']}kWh "
            f"fee={data['meanFeeBps']}bps fills={data['totalFillsExecuted']}"
        )


if __name__ == "__main__":
    main()
