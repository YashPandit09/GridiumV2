"""Acceptance regressions for model provenance, runtime truth and replay."""
import csv
import json
from pathlib import Path
import sys
from threading import Event

from fastapi.testclient import TestClient
from starlette.datastructures import State
import numpy as np
import pytest
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from aegis_env import AegisEnv, DEFAULT_CSV_PATH
from ddpg_agent import percent_to_bps, fee_to_pct
from evaluate import evaluate_policies
from model_registry import approve_candidate, load_approved_policy, verify_candidate, _sha256_file
from policy_monitor import Monitor, WINDOW
from train_agent import train


def candidate(root, seed=42, **options):
    return train(episodes=1, seed=seed, weights_path=root / "actor.pth",
                 manifest_path=root / "candidate.json", log_path=root / "training.csv", **options)


@pytest.fixture(scope="module")
def first(tmp_path_factory):
    return candidate(tmp_path_factory.mktemp("actor"))


def approve(res, store):
    return approve_candidate(res["manifestPath"], res["candidateSha256"], store=store)


def test_published_evaluation_has_complete_aligned_evidence():
    root = Path(__file__).resolve().parents[2]
    result = json.loads((root / "fixtures/policy-comparison.json").read_bytes())
    evidence = root / "docs/evidence/phase-5"
    manifest = json.loads((evidence / "cpu-synthetic-candidate.json").read_bytes())
    assert result["weightsSha256"] == manifest["weightsSha256"]
    v = manifest["validationResults"]
    assert not set(result["heldOutSeeds"]) & set(v["trainingSeeds"] + v["reference"]["seeds"])
    with (evidence / "cpu-synthetic-training.updates.csv").open() as handle:
        updates = list(csv.DictReader(handle))
    assert len(updates) == v["updatesCompleted"] == 36
    for i, update in enumerate(updates, 1):
        assert int(update["step"]) == i * v["updateEvery"]
        assert all(np.isfinite(float(update[key])) for key in ("actorLoss", "criticLoss"))
    scenarios = {}
    assert set(result["policies"]) == {"fixed_134bps", "rule_based", "ddpg"}
    for name, policy in result["policies"].items():
        assert [e["seed"] for e in policy["episodes"]] == result["heldOutSeeds"]
        assert policy["fallbackCount"] == 0
        for episode in policy["episodes"]:
            trace = episode["trace"]
            assert [r["step"] for r in trace] == list(range(1, 49))
            assert sum(r["reward"] for r in trace) == pytest.approx(episode["totalReward"])
            for r in trace:
                key = episode["seed"], r["step"]
                assert scenarios.setdefault(key, r["scenarioSha256"]) == r["scenarioSha256"]
                assert 10 <= r["selectedFeeBps"] <= 500
                if name == "ddpg":
                    assert r["mode"] == "pretrained" and r["fallbackReason"] is None


def test_all_fee_units():
    for bps in range(10, 501):
        assert percent_to_bps(fee_to_pct(bps / 10000)) == bps


def test_reject_missing_or_modified_metadata(first, tmp_path):
    pointer = approve(first, tmp_path)
    assert load_approved_policy(pointer).policy_mode == "fallback_baseline"
    release = tmp_path / "releases" / first["candidateSha256"] / "manifest.json"
    original = release.read_bytes()
    assert load_approved_policy(pointer, allowed_dir=tmp_path).policy_mode == "pretrained"
    for key in ("normalizationConstants", "feeRange", "trainingSeed", "sourceRevision",
                "dataDigest", "validationResults", "modelVersion"):
        changed = json.loads(original)
        del changed[key]
        release.write_text(json.dumps(changed))
        with pytest.raises((ValueError, KeyError)):
            approve_candidate(release, _sha256_file(release), store=tmp_path)
        assert load_approved_policy(pointer, allowed_dir=tmp_path).fallback_reason == "manifest_checksum_mismatch"
    for field, value in (("normalizationConstants", {}), ("feeRange", [0.0, 1.0])):
        release.write_text(json.dumps(first["manifest"] | {field: value}))
        with pytest.raises(ValueError):
            verify_candidate(release)
    for bad in ("[]", "null", "{", '{"manifestSha256": "invalid"}'):
        pointer.write_text(bad)
        ctrl = load_approved_policy(pointer, allowed_dir=tmp_path)
        assert ctrl.select_fee(np.zeros(7))["feeBps"] == 134
        assert ctrl.fallback_reason


def test_delayed_and_failed_decisions_are_visible_and_recover(first, monkeypatch):
    ctrl = verify_candidate(first["manifestPath"])
    monkeypatch.setattr(main, "policy_controller", ctrl)
    monkeypatch.setattr(main.app, "state", State({"paused": True}))
    select = ctrl.select_fee
    with TestClient(main.app) as client:
        sim = main.app.state.simulation
        inputs = sim.env.get_state_dict()
        before = sim.env.market.ledger_snapshot()
        assert select(sim.obs, age_ms=1501)["reason"] == "stale_observation"
        assert select(np.full(7, 2))["reason"] == "feature_out_of_range"
        assert sim.env.market.ledger_snapshot() == before
        monkeypatch.setattr(ctrl, "select_fee", lambda *a, **kw: select(*a, **kw, simulated_delay_ms=21))
        tick = client.post("/step").json()
        status = client.get("/policy-status").json()
        health = client.get("/health").json()
        assert status["step"] == tick["step"] == 1
        assert status["lastInputs"] == inputs
        assert status["outcome"]["reward"] == tick["reward"]
        assert status["lastFeeBps"] == tick["feeBps"] == 134
        assert status["lastDecision"]["latencyMs"] >= 21
        assert tick["policyMode"] == status["policyMode"] == health["ddpgMode"] == "fallback_baseline"
        assert tick["fallbackReason"] == status["fallbackReason"] == "inference_latency_exceeded"
        assert not tick["ddpgActive"]
        monkeypatch.setattr(ctrl, "select_fee", select)
        with monkeypatch.context() as patch:
            def broken(_):
                raise RuntimeError("offline")
            patch.setattr(ctrl.actor, "forward", broken)
            assert client.post("/step").json()["fallbackReason"] == "inference_failed"
            patch.setattr(ctrl.actor, "forward", lambda _: torch.tensor(float("nan")))
            assert client.post("/step").json()["fallbackReason"] == "invalid_nonfinite_output"
        sim.observed_at -= 2
        assert client.post("/step").json()["fallbackReason"] == "stale_observation"
        ctrl.latency_budget_ms = 1000
        assert client.post("/step").json()["ddpgActive"]
        assert client.get("/policy-status").json()["fallbackReason"] is None


def test_slow_actor_does_not_block_subsequent_decisions(first, monkeypatch):
    ctrl = verify_candidate(first["manifestPath"])
    release = Event()
    def blocked(_):
        release.wait(timeout=3)
        return torch.tensor(0.99)
    monkeypatch.setattr(ctrl.actor, "forward", blocked)
    try:
        first_decision = ctrl.select_fee(np.zeros(7))
        assert first_decision["feeBps"] == 134
        assert first_decision["reason"] == "inference_latency_exceeded"
        assert ctrl.select_fee(np.zeros(7))["reason"] == "inference_busy"
    finally:
        release.set()
    ctrl.inflight.result(timeout=3)
    assert ctrl.last_decision["feeBps"] == 134


def test_rollback_and_held_out_guard(first, tmp_path):
    pointer = approve(first, tmp_path)
    def compare(seed):
        # Compare model outputs on rollback without scheduler jitter. Live timeout
        # behavior is covered by test_slow_actor_does_not_block_subsequent_decisions.
        result = evaluate_policies(seeds=[seed], manifest_path=pointer, allowed_dir=tmp_path,
                                   enforce_deadline=False)
        assert result["deadlineEnforced"] is False
        actors = result["policies"]["ddpg"]
        assert actors["fallbackCount"] == 0
        trace = actors["episodes"][0]["trace"]
        return actors["modelVersion"], [(r["selectedFeeBps"], r["terms"], r["reward"]) for r in trace]

    for seed in (42, 43, 59, 3000):
        with pytest.raises(ValueError, match="overlap"):
            compare(seed)
    prior = compare(100)
    approve(candidate(tmp_path / "second", seed=7), tmp_path)
    assert compare(100)[0] != prior[0]
    approve(first, tmp_path)
    assert prior == compare(100)


def test_sustained_monitoring(first):
    monitor = Monitor(first["manifest"]["validationResults"]["reference"])
    env = AegisEnv()
    env.reset(seed=700)
    info = env.step([0.05])[-1]
    info["reward"] = -1.0
    for i in range(WINDOW * 2):
        monitor.observe(np.ones(7), info, i + 1, True)
        if i == WINDOW - 1:
            assert monitor.report["state"] == "watch"
    assert monitor.report["state"] == "review"
    assert {"feeBps", "reward", "grid_load_norm"}.issubset(monitor.report["sustained"])
    monitor.observe(np.ones(7), info, 25, False)
    assert monitor.report["state"] == "fallback"


def test_csv_partition_and_scenario_identity(tmp_path):
    path = tmp_path / "days.csv"
    with DEFAULT_CSV_PATH.open() as handle:
        rows = [dict(r, split="train", imputed=False) for r in csv.DictReader(handle)]

    def write(items):
        with path.open("w", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(items)

    for invalid in (rows[:1], rows[:-1], rows[::-1], [dict(r, split="eval") for r in rows],
                    [dict(rows[0], imputed=True)] + rows[1:], [dict(rows[0], load_kw="nan")] + rows[1:]):
        write(invalid)
        with pytest.raises(ValueError):
            AegisEnv(source="csv", csv_path=path)
    write(rows)
    trained = candidate(tmp_path, source="csv", data_path=path)
    pointer = approve(trained, tmp_path)
    def evaluate():
        return evaluate_policies(source="csv", data_path=path, manifest_path=pointer,
                                 allowed_dir=tmp_path, seeds=[100])
    with pytest.raises(ValueError):
        evaluate()
    write([dict(r, split="eval") for r in rows])
    with pytest.raises(ValueError, match="distinct days"):
        evaluate()
    later = [dict(r, split="eval", timestamp=r["timestamp"].replace("01-01T", "01-02T")) for r in rows]
    write(rows + later)
    with pytest.raises(ValueError, match="distinct days"):
        evaluate()
    later[3]["load_kw"] = "2.0"
    write(rows + later)
    assert evaluate()["dates"] == ["2000-01-02"]
