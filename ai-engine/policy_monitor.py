"""Offline calibration and non-overlapping live monitoring. No model updates."""
import numpy as np

from aegis_env import AegisEnv, FEATURE_ORDER
from ddpg_agent import fee_to_bps


WINDOW = 12
METRICS = FEATURE_ORDER + ["feeBps", "reward", "unmetKwh", "spillKwh", "boundFraction"]
FLOORS = [0.01] * 7 + [1, 0.005, 0.01, 0.01, 0.02]


def row(obs, info):
    space = AegisEnv.observation_space
    endpoints = np.mean((obs <= space.low) | (obs >= space.high))
    terms = info["rewardTerms"]
    return [*map(float, obs), info["feeBps"], info["reward"], terms["unmetAfterMarketKwh"],
            terms["spillAfterMarketKwh"], float(endpoints)]


def training_seeds(seed, episodes):
    return [seed, seed + 1] + [seed + 17 * i for i in range(1, episodes + 1)]


def calibrate(agent, used, flexible_fraction):
    # The live lab is synthetic even for a CSV-trained actor. Never fit
    # reference statistics or tune alert limits on the evaluation days.
    seeds = [i for i in range(3000, 3004 + len(used)) if i not in used][:4]
    env = AegisEnv(flexible_fraction=flexible_fraction)
    samples = []
    for seed in seeds:
        obs, _ = env.reset(seed=seed)
        for _ in range(env.max_steps):
            bps = fee_to_bps(agent.select_action(obs, explore=False))
            nxt, _, _, _, info = env.step([bps / 10000])
            samples.append(row(obs, info))
            obs = nxt
    windows = np.array(samples).reshape(-1, WINDOW, len(METRICS)).mean(axis=1)
    mean = windows.mean(axis=0)
    scale = np.maximum(windows.std(axis=0), FLOORS)
    limit = max(2.5, float(np.quantile(np.abs(windows - mean) / scale, 0.99)))
    return dict(seeds=seeds, metrics=METRICS, window=WINDOW, threshold=limit,
                mean=mean.tolist(), scale=scale.tolist())


class Monitor:
    def __init__(self, reference):
        self.reference = reference
        self.samples = []
        self.previous = set()
        self.report = {"state": "collecting" if reference else "no_reference", "flags": []}

    def observe(self, obs, info, step, active):
        if not self.reference:
            return
        if not active:
            self.samples.clear()
            self.previous.clear()
            self.report = {"state": "fallback", "flags": [], "step": step}
            return
        self.samples.append(row(obs, info))
        if len(self.samples) < WINDOW:
            return
        delta = np.abs(np.mean(self.samples, axis=0) - self.reference["mean"])
        flags = {name for name, z in zip(METRICS, delta / self.reference["scale"])
                 if z > self.reference["threshold"]}
        sustained = flags & self.previous
        self.report = dict(state="review" if sustained else "watch" if flags else "normal",
                           step=step, window=WINDOW, flags=sorted(flags), sustained=sorted(sustained))
        self.previous = flags
        self.samples.clear()
