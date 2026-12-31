"""Characterization tests for the inherited engine. No weights or CSV required."""
from pathlib import Path
import sys

import numpy as np
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from aegis_env import AegisEnv
from aegis_training_env import AegisGridEnv


@pytest.fixture(scope="module")
def client():
    with TestClient(main.app) as test_client:
        yield test_client


def test_engine_stream(client):
    with client.websocket_connect("/ws") as ws:
        frames = [ws.receive_json() for _ in range(5)]
    steps = [frame["step"] for frame in frames]
    assert all(a < b for a, b in zip(steps, steps[1:]))
    assert client.get("/health").json()["step"] >= steps[-1]
    assert len(client.get("/nodes").json()["nodes"]) == 15
    tick = client.get("/tick").json()
    assert tick["step"] >= steps[-1]
    assert tick["slashEvents"] == tick["events"]
    for frame in [*frames, tick]:
        assert np.isfinite([frame[key] for key in (
            "gridLoad", "generation", "swapFee", "gridImbalance", "reward", "price"
        )]).all()
        assert len(frame["nodes"]) == 15


def test_commands_and_missing_routes(client):
    response = client.post("/chaos", json={"type": "cloud_cover"})
    assert response.status_code == 200
    assert response.json()["status"] == "injected"
    assert response.json()["event"] == "cloud_cover"
    assert client.post("/chaos/reset").json()["status"] == "cleared"
    # Phase 4 implements POST /swap with strict validation on required fields.
    assert client.post("/swap", json={}).status_code == 422


def test_actor_weights_round_trip(tmp_path):
    import torch

    agent = main.DDPGAgent()
    weights = tmp_path / "actor.pth"
    agent.save(weights)
    restored = main.DDPGAgent()
    restored.load(weights)
    for layer, expected in agent.actor.state_dict().items():
        torch.testing.assert_close(restored.actor.state_dict()[layer], expected)
        torch.testing.assert_close(restored.actor_target.state_dict()[layer], expected)


def test_legacy_training_shape():
    # Phase 5 (P1-04): AegisGridEnv now shares the unified 7-dim contract; legacy 3-dim vectors are rejected.
    from aegis_training_env import build_legacy_3dim_obs
    from model_registry import PolicyController

    unified = AegisGridEnv()
    obs, _ = unified.reset(seed=0)
    assert obs.shape == (7,)
    assert obs.dtype == np.float32
    assert main.agent.actor.net[0].in_features == 7

    legacy_obs = build_legacy_3dim_obs(1, 55, 0.08)
    assert legacy_obs.shape == (3,)
    with pytest.raises(ValueError, match="Expected state shape"):
        main.agent.select_action(legacy_obs, explore=False)
    ctrl = PolicyController()
    fallback = ctrl.select_fee(legacy_obs)
    assert fallback["mode"] == "fallback_baseline"
    assert fallback["feeBps"] == 134
    assert isinstance(main.agent.select_action(np.zeros(7, dtype=np.float32), explore=False), float)


def trajectory(seed, fee, flexible_fraction=0.3):
    np.random.seed(seed)
    env = AegisEnv(flexible_fraction=flexible_fraction)
    env.reset(seed=seed)
    rows = []
    for i in range(48):
        if i == 18:
            env.simulate_cloud_cover()
        if i == 31:
            env.simulate_peak_demand()
        obs, reward, _, _, info = env.step([fee])
        rows.append([*obs, reward, info["gridImbalance"], info["price"],
                     info["energyReserve"], info["stableReserve"], info["swapFee"]])
    return np.array(rows)


def test_paired_fees():
    # Phase 4: flexible demand responds to fee; inflexible control stays unchanged.
    low, high = [np.vstack([trajectory(seed, fee) for seed in range(10)])
                 for fee in (0.001, 0.05)]
    assert low.shape == high.shape == (480, 13)
    assert np.isfinite(low).all() and np.isfinite(high).all()
    delta = np.max(np.abs(low - high), axis=0)
    assert delta[10] > 0 or delta[11] > 0 or delta[9] > 0
    assert delta[-1] == pytest.approx(0.049)

    fixed_low, fixed_high = [np.vstack([trajectory(seed, fee, flexible_fraction=0.0) for seed in range(2)])
                             for fee in (0.001, 0.05)]
    np.testing.assert_array_equal(np.max(np.abs(fixed_low - fixed_high), axis=0)[:-1], np.zeros(12))
    print("480 paired steps (flexible), maximum absolute differences:", delta)
