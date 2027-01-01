"""Phase 14 controller and security experiments, as frozen in protocol.md.

Run from the repository root. Refuses to overwrite an existing raw file.
The DDPG actor is trained and approved inside results/v1/sandbox; the service store is untouched.
"""
import gzip
import hashlib
import json
import platform
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "ai-engine"))

from aegis_env import AegisEnv  # noqa: E402
from ddpg_agent import DEVICE  # noqa: E402
from evaluate import run_policy_episode  # noqa: E402
from evaluate_security import paired_cases  # noqa: E402
from model_registry import approve_candidate, load_approved_policy  # noqa: E402
from train_agent import train  # noqa: E402

OUT = ROOT / "experiments/results/v2"
SCENARIOS = ("ordinary", "cloud", "peak", "combined")
POLICIES = ("fixed_134bps", "rule_based", "ddpg")
SEEDS = list(range(14001, 14011))
EXTENSION = list(range(14011, 14031))
BOOTSTRAP_SEED, DRAWS = 140014, 10000
# Timing depends on the host, so a rerun is not expected to reproduce it.
TIMING = ("latencyMs",)


def interval(values):
    """Percentile 95% interval of the mean over paired days."""
    values = np.asarray(values, dtype=float)
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    means = values[rng.integers(0, len(values), (DRAWS, len(values)))].mean(axis=1)
    low, high = np.quantile(means, [0.025, 0.975])
    return float(low), float(high)


def sandbox_policy():
    box = OUT / "sandbox"
    result = train(seed=42, episodes=6, warmup_steps=256, update_every=8,
                   weights_path=box / "candidate.pth", manifest_path=box / "candidate.json",
                   log_path=box / "train.csv")
    approve_candidate(box / "candidate.json", result["candidateSha256"], store=box / "store")
    controller = load_approved_policy(allowed_dir=box / "store")
    if controller.policy_mode != "pretrained":
        raise RuntimeError(f"Sandbox actor did not load: {controller.fallback_reason}")
    return controller


def episodes(env, controller, scenario, seeds):
    rows = []
    for seed in seeds:
        digests = None
        for policy in POLICIES:
            episode = run_policy_episode(env, policy, controller, seed=seed, scenario=scenario,
                                         enforce_deadline=False)
            current = [step["scenarioSha256"] for step in episode["trace"]]
            if digests is not None and current != digests:
                raise RuntimeError(f"Inputs diverged: {scenario} seed {seed} {policy}")
            digests = current
            rows.append(dict(episode, scenario=scenario, policy=policy))
    return rows


def unmet_differences(rows, candidate):
    """Candidate minus fixed fee, dropping any seed on which the actor fell back."""
    table = {(r["seed"], r["policy"]): r for r in rows}
    return [table[seed, candidate]["unmetAfterMarketKwh"] - table[seed, "fixed_134bps"]["unmetAfterMarketKwh"]
            for seed in sorted({r["seed"] for r in rows})
            if table[seed, "ddpg"]["fallbackCount"] == 0]


def imprecise(rows):
    for candidate in ("rule_based", "ddpg"):
        values = unmet_differences(rows, candidate)
        if not values:
            return True
        low, high = interval(values)
        if high - low > 1:
            return True
    return False


def comparable(episode):
    trace = [{k: v for k, v in step.items() if k not in TIMING} for step in episode["trace"]]
    return json.dumps(dict(episode, trace=trace), sort_keys=True)


def write_rows(path, rows):
    with gzip.open(path, "xt", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, allow_nan=False) + "\n")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    raw, security = OUT / "controller.ndjson.gz", OUT / "security.ndjson.gz"
    if raw.exists() or security.exists():
        raise SystemExit("Raw results already exist; choose a new version directory")
    controller = sandbox_policy()
    env = AegisEnv(flexible_fraction=0.30)
    rows, extended = [], []
    for scenario in SCENARIOS:
        initial = episodes(env, controller, scenario, SEEDS)
        rows += initial
        if imprecise(initial):
            extended.append(scenario)
            rows += episodes(env, controller, scenario, EXTENSION)
        print(scenario, "extended" if scenario in extended else "initial only", flush=True)

    first = next(r for r in rows if r["scenario"] == "combined" and r["seed"] == SEEDS[0]
                 and r["policy"] == "ddpg")
    again = run_policy_episode(env, "ddpg", controller, seed=SEEDS[0], scenario="combined",
                               enforce_deadline=False)
    rerun_matches = comparable(dict(again, scenario="combined", policy="ddpg")) == comparable(first)

    write_rows(raw, rows)
    write_rows(security, paired_cases(SEEDS))
    sources = ["experiments/protocol.md", "experiments/run.py", "experiments/admission.cjs",
               "fixtures/scenarios.json", "ai-engine/evaluate.py", "ai-engine/evaluate_security.py",
               "ai-engine/market.py", "ai-engine/aegis_env.py", "backend/security/response.js"]
    dirty = subprocess.check_output(["git", "-c", f"safe.directory={ROOT.as_posix()}", "status", "--porcelain", "--", *sources],
                                    cwd=ROOT, text=True).strip()
    manifest = {
        "version": 2,
        "revision": subprocess.check_output(["git", "-c", f"safe.directory={ROOT.as_posix()}", "rev-parse", "HEAD"],
                                            cwd=ROOT, text=True).strip(),
        "workingTree": "Uncommitted changes present; file digests identify what ran" if dirty else "clean",
        "enforceDeadline": False,
        "sourceSha256": {s: hashlib.sha256((ROOT / s).read_bytes()).hexdigest() for s in sources},
        "environments": list(SCENARIOS), "controllers": list(POLICIES),
        "seeds": SEEDS, "extensionSeeds": EXTENSION, "extendedEnvironments": extended,
        "trainingSeeds": controller.manifest["validationResults"]["trainingSeeds"],
        "modelVersion": controller.model_version,
        "weightsSha256": controller.manifest["weightsSha256"],
        "primaryOutcomes": ["unmetAfterMarketKwh per simulated day", "incorrectly settled Wh per disputed case"],
        "bootstrap": {"seed": BOOTSTRAP_SEED, "draws": DRAWS},
        "rerun": {"environment": "combined", "seed": SEEDS[0], "policy": "ddpg",
                  "matches": rerun_matches, "excluded": list(TIMING)},
        "host": {"platform": platform.platform(), "processor": platform.processor(),
                 "python": platform.python_version(), "numpy": np.__version__,
                 "torch": torch.__version__, "device": str(DEVICE), "cuda": torch.cuda.is_available()},
    }
    (ROOT / "experiments/manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("rerun matches:", rerun_matches)
    if not rerun_matches:
        raise SystemExit("Determinism check failed")


if __name__ == "__main__":
    main()
