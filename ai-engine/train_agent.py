"""Unified DDPG training CLI using the 7-dim AegisEnv contract (Phase 5).

Fixes legacy mismatches:
- Runs the same 7-dim observation vector and Gymnasium step contract as serving.
- Uses scalar fee fractions in [0.001, 0.05] and normalizes once in agent.store().
- Optimizes the exact same post-dispatch reward function logged by AegisEnv.
- Logs per-update critic/actor losses (checking finiteness) and reward terms.
- Saves weights + candidate manifest via model_registry.save_bundle() and verifies
  a reloaded actor reproduces the exact fixed-input decision.
"""
from __future__ import annotations

import argparse
import csv
import math
from pathlib import Path
import random
import time

import numpy as np
import torch

from aegis_env import AegisEnv, FEE_MAX, FEE_MIN
from ddpg_agent import BATCH_SIZE, DDPGAgent, fee_to_bps
from model_registry import DEFAULT_STORE_DIR, PROBE, save_bundle, verify_candidate, _sha256_file
from policy_monitor import calibrate, training_seeds

CANDIDATES = DEFAULT_STORE_DIR / "candidates"
DEFAULT_WEIGHTS_PATH = CANDIDATES / "actor.pth"
CANDIDATE_PATH = CANDIDATES / "candidate.json"
DEFAULT_LOG_PATH = Path(__file__).resolve().parent / "training_log.csv"


def _seed_all(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)


def train(
    *,
    source: str = "synthetic",
    data_path: str | Path | None = None,
    day_start: int = 0,
    day_count: int | None = None,
    episodes: int = 10,
    warmup_steps: int = 256,
    update_every: int = 8,
    seed: int = 42,
    flexible_fraction: float = 0.30,
    weights_path: str | Path = DEFAULT_WEIGHTS_PATH,
    manifest_path: str | Path = CANDIDATE_PATH,
    log_path: str | Path = DEFAULT_LOG_PATH,
    model_version: str | None = None,
) -> dict:
    if episodes < 1 or update_every < 1 or seed < 0:
        raise ValueError("Invalid training schedule")
    if warmup_steps < BATCH_SIZE:
        raise ValueError(f"warmup_steps must be >= BATCH_SIZE ({BATCH_SIZE})")
    _seed_all(seed)
    rng = np.random.default_rng(seed)
    env = AegisEnv(
        source=source,
        csv_path=data_path,
        day_start=day_start,
        day_count=day_count,
        flexible_fraction=flexible_fraction,
    )
    agent = DDPGAgent()

    # Warmup fills the replay buffer with uniform scalar fee fractions.
    obs, _ = env.reset(seed=seed)
    for _ in range(warmup_steps):
        fee = float(rng.uniform(FEE_MIN, FEE_MAX))
        next_obs, reward, terminated, truncated, info = env.step(np.array([fee], dtype=np.float32))
        done = terminated or truncated
        agent.store(obs, info["swapFee"], reward, next_obs, float(done))
        obs = env.reset(seed=seed + 1)[0] if done else next_obs

    log_file = Path(log_path)
    log_file.parent.mkdir(parents=True, exist_ok=True)
    t_start = time.perf_counter()
    update_losses: list[dict] = []
    episode_summaries: list[dict] = []
    global_step = 0

    updates_file = log_file.with_suffix(".updates.csv")
    with (log_file.open("w", encoding="utf-8", newline="") as handle,
          updates_file.open("w", encoding="utf-8", newline="") as raw):
        updates = csv.writer(raw)
        updates.writerow(["episode", "step", "criticLoss", "actorLoss"])
        writer = csv.writer(handle)
        writer.writerow([
            "episode", "total_reward", "avg_reward", "mean_critic_loss",
            "mean_actor_loss", "num_updates", "mean_fee_bps",
            "unmet_after_kwh", "spill_after_kwh", "price_vol_penalty",
        ])
        for ep in range(1, episodes + 1):
            obs, _ = env.reset(seed=seed + ep * 17)
            agent.noise.reset()
            ep_reward = 0.0
            ep_critic: list[float] = []
            ep_actor: list[float] = []
            ep_fees_bps: list[int] = []
            ep_unmet = 0.0
            ep_spill = 0.0
            ep_vol = 0.0
            ep_steps = 0

            while True:
                fee = agent.select_action(obs, explore=True)
                next_obs, reward, terminated, truncated, info = env.step(np.array([fee], dtype=np.float32))
                done = terminated or truncated
                agent.store(obs, info["swapFee"], reward, next_obs, float(done))
                global_step += 1

                if global_step % update_every == 0:
                    c_loss, a_loss = agent.update()
                    if c_loss is not None:
                        if not (math.isfinite(c_loss) and math.isfinite(a_loss)):
                            raise RuntimeError(f"Nonfinite loss detected: critic={c_loss}, actor={a_loss}")
                        ep_critic.append(float(c_loss))
                        ep_actor.append(float(a_loss))
                        updates.writerow([ep, global_step, float(c_loss), float(a_loss)])
                        update_losses.append({
                            "step": global_step,
                            "criticLoss": round(float(c_loss), 6),
                            "actorLoss": round(float(a_loss), 6),
                        })

                terms = info["rewardTerms"]
                ep_reward += float(reward)
                ep_fees_bps.append(int(info["feeBps"]))
                ep_unmet += float(terms["unmetAfterMarketKwh"])
                ep_spill += float(terms["spillAfterMarketKwh"])
                ep_vol += float(terms["priceVolatilityPenalty"])
                ep_steps += 1
                obs = next_obs
                if done:
                    break

            avg_r = float(np.mean([e["totalReward"] for e in episode_summaries] + [ep_reward]))
            summary = {
                "episode": ep,
                "totalReward": round(ep_reward, 4),
                "avgReward": round(avg_r, 4),
                "meanCriticLoss": round(float(np.mean(ep_critic)), 6) if ep_critic else None,
                "meanActorLoss": round(float(np.mean(ep_actor)), 6) if ep_actor else None,
                "numUpdates": len(ep_critic),
                "meanFeeBps": round(float(np.mean(ep_fees_bps)), 2),
                "unmetAfterKwh": round(ep_unmet, 4),
                "spillAfterKwh": round(ep_spill, 4),
                "priceVolPenalty": round(ep_vol, 4),
            }
            episode_summaries.append(summary)
            writer.writerow([
                ep, summary["totalReward"], summary["avgReward"],
                summary["meanCriticLoss"] if summary["meanCriticLoss"] is not None else "",
                summary["meanActorLoss"] if summary["meanActorLoss"] is not None else "",
                summary["numUpdates"], summary["meanFeeBps"],
                summary["unmetAfterKwh"], summary["spillAfterKwh"],
                summary["priceVolPenalty"],
            ])

    if not update_losses:
        raise RuntimeError("Training completed with zero gradient updates")

    agent.actor.eval()
    probe = np.array(PROBE, dtype=np.float32)
    orig_fee = agent.select_action(probe, explore=False)
    orig_bps = fee_to_bps(orig_fee)
    elapsed_s = time.perf_counter() - t_start
    used = training_seeds(seed, episodes)
    reference = calibrate(agent, used, flexible_fraction)
    dataset = env.data_digest if source == "synthetic" else f"csv-{env.data_digest[:10]}-{env.dates[0]}"
    version = model_version or f"ddpg-v2-{dataset}-s{seed}-e{episodes}"
    manifest = save_bundle(
        agent.actor,
        weights_path,
        manifest_path,
        model_version=version,
        training_seed=seed,
        data_digest=env.data_digest,
        validation_results={
            "source": source,
            "episodes": episodes,
            "warmupSteps": warmup_steps,
            "updateEvery": update_every,
            "trainingSeeds": used,
            "flexibleFraction": flexible_fraction,
            "dates": env.dates,
            "dayHashes": env.day_hashes,
            "reference": reference,
            "updatesCompleted": len(update_losses),
            "finalCriticLoss": update_losses[-1]["criticLoss"],
            "finalActorLoss": update_losses[-1]["actorLoss"],
            "meanEpisodeReward": round(float(np.mean([e["totalReward"] for e in episode_summaries])), 4),
            "elapsedSeconds": round(elapsed_s, 3),
            "probeFeeBps": orig_bps,
        },
    )

    reloaded = verify_candidate(manifest_path)
    if reloaded.policy_mode != "pretrained":
        raise RuntimeError(f"Saved bundle failed reload verification: {reloaded.fallback_reason}")
    reloaded_decision = reloaded.select_fee(probe)
    if reloaded_decision["mode"] != "pretrained" or reloaded_decision["feeBps"] != orig_bps:
        raise RuntimeError(
            f"Reloaded actor mismatch: expected {orig_bps} bps, got {reloaded_decision['feeBps']} bps"
        )

    return {
        "manifest": manifest,
        "updatesCompleted": len(update_losses),
        "updateLosses": update_losses,
        "episodes": episode_summaries,
        "probeFeeBps": orig_bps,
        "reloadedFeeBps": reloaded_decision["feeBps"],
        "weightsPath": str(Path(weights_path).resolve()),
        "manifestPath": str(Path(manifest_path).resolve()),
        "logPath": str(log_file.resolve()),
        "updatesPath": str(updates_file.resolve()),
        "candidateSha256": _sha256_file(Path(manifest_path)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Train the unified 7-dim Gridium DDPG agent.")
    parser.add_argument("--source", choices=["synthetic", "csv"], default="synthetic")
    parser.add_argument("--data", type=str, default=None, help="CSV path when --source=csv")
    parser.add_argument("--day-start", type=int, default=0)
    parser.add_argument("--day-count", type=int, default=None)
    parser.add_argument("--episodes", type=int, default=10)
    parser.add_argument("--warmup", type=int, default=256)
    parser.add_argument("--update-every", type=int, default=8)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--output", type=str, default=str(DEFAULT_WEIGHTS_PATH))
    parser.add_argument("--manifest", type=str, default=str(CANDIDATE_PATH))
    parser.add_argument("--log", type=str, default=str(DEFAULT_LOG_PATH))
    parser.add_argument("--model-version", type=str, default=None)
    args = parser.parse_args()
    result = train(
        source=args.source,
        data_path=args.data,
        day_start=args.day_start,
        day_count=args.day_count,
        episodes=args.episodes,
        warmup_steps=args.warmup,
        update_every=args.update_every,
        seed=args.seed,
        weights_path=args.output,
        manifest_path=args.manifest,
        log_path=args.log,
        model_version=args.model_version,
    )
    print(f"Candidate only: {result['manifestPath']} SHA-256 {result['candidateSha256']}")
    print(
        f"PASS train: model={result['manifest']['modelVersion']} "
        f"updates={result['updatesCompleted']} "
        f"final_critic={result['updateLosses'][-1]['criticLoss']} "
        f"probe={result['probeFeeBps']}bps reload={result['reloadedFeeBps']}bps"
    )


if __name__ == "__main__":
    main()
