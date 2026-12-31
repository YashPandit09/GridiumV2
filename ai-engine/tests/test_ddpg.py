"""Phase 5 tests for unified DDPG interface, training persistence, registry integrity, fallback, and evaluation."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest
import torch
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aegis_env import AegisEnv, BASELINE_FEE, BASELINE_FEE_BPS, FEATURE_ORDER, FEE_MAX, FEE_MIN
from aegis_training_env import AegisGridEnv
from ddpg_agent import Actor, DDPGAgent, fee_to_bps, fee_to_pct
from evaluate import evaluate_policies
import main
from model_registry import drift_summary, load_approved_policy, save_bundle
from train_agent import train

ROOT = Path(__file__).resolve().parents[2]
SAMPLE_CSV = ROOT / "fixtures" / "sample_day.csv"


@pytest.mark.parametrize("source", ["synthetic", "csv"])
def test_unified_env_both_data_modes(source):
    env = AegisEnv(source=source, csv_path=SAMPLE_CSV if source == "csv" else None)
    obs, info = env.reset(seed=7)
    assert obs.shape == (7,)
    assert obs.dtype == np.float32
    assert env.observation_space.contains(obs)
    assert info["source"] == source

    terminated = False
    steps = 0
    while not terminated:
        obs, reward, terminated, truncated, step_info = env.step(np.array([BASELINE_FEE], dtype=np.float32))
        assert obs.shape == (7,)
        assert obs.dtype == np.float32
        assert env.observation_space.contains(obs)
        assert np.isfinite(reward)
        assert not truncated
        assert "rewardTerms" in step_info
        steps += 1
        assert steps <= env.max_steps
    assert steps == env.max_steps


def test_training_wrapper_matches_unified_7dim_space():
    env = AegisGridEnv(csv_path=SAMPLE_CSV)
    obs, _ = env.reset(seed=11)
    assert obs.shape == (7,)
    assert obs.dtype == np.float32
    assert env.observation_space == AegisEnv.observation_space


def test_action_unit_consistency_00134():
    agent = DDPGAgent()
    s = np.array([0.1, 0.2, 0.1, 0.5, 0.421, 0.0421, 0.5], dtype=np.float32)
    agent.store(s, BASELINE_FEE, 0.5, s, 0.0)
    _, stored_norm, _, _, _ = agent.buffer.buffer[-1]
    expected_norm = (BASELINE_FEE - FEE_MIN) / (FEE_MAX - FEE_MIN)
    assert float(stored_norm[0]) == pytest.approx(expected_norm, abs=1e-6)
    assert fee_to_pct(BASELINE_FEE) == 1.34
    assert fee_to_bps(BASELINE_FEE) == BASELINE_FEE_BPS == 134


def test_short_training_updates_finite_losses_and_reload_reproduces(tmp_path):
    w_path = tmp_path / "actor.pth"
    m_path = tmp_path / "approved-manifest.json"
    l_path = tmp_path / "training_log.csv"
    res = train(
        source="synthetic",
        episodes=6,
        warmup_steps=256,
        update_every=8,
        seed=42,
        weights_path=w_path,
        manifest_path=m_path,
        log_path=l_path,
        model_version="test-ddpg-v1",
    )
    assert res["updatesCompleted"] >= 1
    assert all(
        np.isfinite(row["criticLoss"]) and np.isfinite(row["actorLoss"])
        for row in res["updateLosses"]
    )
    assert res["probeFeeBps"] == res["reloadedFeeBps"]
    assert 10 <= res["reloadedFeeBps"] <= 500
    manifest = json.loads(m_path.read_text(encoding="utf-8"))
    assert manifest["featureOrder"] == FEATURE_ORDER
    assert manifest["actionUnits"] == "fee_fraction"
    assert l_path.exists()


def test_rejected_bundles_nonfinite_features_and_latency_fallback(tmp_path):
    # 1. Missing manifest -> fallback_baseline (134 bps).
    missing = load_approved_policy(tmp_path / "absent.json")
    assert missing.policy_mode == "fallback_baseline"
    assert missing.fallback_reason == "manifest_missing"
    d = missing.select_fee(np.zeros(7, dtype=np.float32))
    assert d["feeBps"] == 134

    # 2. Legacy 3-input checkpoint -> explicit compatibility error.
    legacy_actor = Actor(state_dim=3)
    save_bundle(
        legacy_actor,
        tmp_path / "legacy3.pth",
        tmp_path / "legacy3.json",
        model_version="legacy-3dim",
        training_seed=1,
        data_digest="legacy",
    )
    legacy_ctrl = load_approved_policy(tmp_path / "legacy3.json", allowed_dir=tmp_path)
    assert legacy_ctrl.policy_mode == "fallback_baseline"
    assert "incompatible_input_dim" in legacy_ctrl.fallback_reason

    # 3. Valid 7-dim bundle tampered -> checksum mismatch.
    good_actor = Actor(state_dim=7)
    save_bundle(
        good_actor,
        tmp_path / "good.pth",
        tmp_path / "good.json",
        model_version="good-v1",
        training_seed=1,
        data_digest="synthetic",
    )
    valid = load_approved_policy(tmp_path / "good.json", allowed_dir=tmp_path, latency_budget_ms=20.0)
    assert valid.policy_mode == "pretrained"

    # Nonfinite feature rejected without mutating balances or returning NaN.
    bad_obs = np.zeros(7, dtype=np.float32)
    bad_obs[2] = np.nan
    nan_dec = valid.select_fee(bad_obs)
    assert nan_dec["mode"] == "fallback_baseline"
    assert nan_dec["reason"] == "invalid_nonfinite_feature"
    assert nan_dec["feeBps"] == 134

    # Simulated inference delay exceeding budget falls back to 134 bps.
    slow_dec = valid.select_fee(np.zeros(7, dtype=np.float32), simulated_delay_ms=50.0)
    assert slow_dec["mode"] == "fallback_baseline"
    assert slow_dec["reason"] == "inference_latency_exceeded"
    assert slow_dec["feeBps"] == 134

    # Bad schema version rejected.
    bad_manifest = json.loads((tmp_path / "good.json").read_text(encoding="utf-8"))
    bad_manifest["schemaVersion"] = 99
    (tmp_path / "bad_schema.json").write_text(json.dumps(bad_manifest), encoding="utf-8")
    assert "incompatible_schema_version" in load_approved_policy(tmp_path / "bad_schema.json").fallback_reason

    # Tampered weights file rejected.
    torch.save(good_actor.state_dict(), tmp_path / "tampered.pth")
    tampered_manifest = json.loads((tmp_path / "good.json").read_text(encoding="utf-8"))
    tampered_manifest["weightsFile"] = "tampered.pth"
    with open(tmp_path / "tampered.pth", "ab") as f:
        f.write(b"tamper")
    (tmp_path / "tampered.json").write_text(json.dumps(tampered_manifest), encoding="utf-8")
    assert load_approved_policy(tmp_path / "tampered.json", allowed_dir=tmp_path).fallback_reason == "weights_checksum_mismatch"


def test_drift_summary_flags_sustained_shift():
    ref_mean = np.zeros(7)
    ref_std = np.ones(7)
    normal = np.zeros((10, 7))
    shifted = np.zeros((10, 7))
    shifted[:, 0] = 4.0
    assert drift_summary(normal, ref_mean, ref_std)["driftDetected"] is False
    report = drift_summary(shifted, ref_mean, ref_std)
    assert report["driftDetected"] is True
    assert report["flaggedFeatures"][0]["feature"] == FEATURE_ORDER[0]


def test_held_out_comparison_exports_three_aligned_policies(tmp_path):
    out_file = tmp_path / "cmp.json"
    art = evaluate_policies(seeds=[100], manifest_path=tmp_path / "absent.json", output_path=out_file, include_traces=True)
    assert out_file.exists()
    assert set(art["policies"].keys()) == {"fixed_134bps", "rule_based", "ddpg"}
    assert art["explorationDisabled"] is True
    assert art["updatesDisabled"] is True
    for name, data in art["policies"].items():
        assert len(data["episodes"][0]["trace"]) == 48, name
    assert art["policies"]["ddpg"]["policyMode"] == "fallback_baseline"


def test_policy_status_and_comparison_api_endpoints():
    main.app.state.paused = True
    try:
        with TestClient(main.app) as client:
            client.post("/step")
            st = client.get("/policy-status")
            assert st.status_code == 200
            sd = st.json()
            assert sd["authority"] == "recommend_fee_only"
            assert sd["feeRangeBps"] == [10, 500]
            assert sd["onlineLearningEnabled"] is False
            assert len(sd["featureOrder"]) == 7

            cmp_resp = client.get("/policy-comparison")
            if (ROOT / "fixtures" / "policy-comparison.json").exists():
                assert cmp_resp.status_code == 200
                assert set(cmp_resp.json()["policies"].keys()) == {"fixed_134bps", "rule_based", "ddpg"}
            else:
                assert cmp_resp.status_code == 503
    finally:
        main.app.state.paused = False
