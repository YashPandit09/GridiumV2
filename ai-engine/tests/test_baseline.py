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
        # P1-01. Remove the characterization when telemetry is wired through.
        assert frame["nodes"] == []
    print("5 advancing WebSocket frames, REST nodes=15, stream nodes=0 (P1-01)")


def test_commands_and_missing_routes(client):
    response = client.post("/chaos", json={"type": "cloud_cover"})
    assert response.status_code == 200
    assert response.json() == {"status": "injected", "event": "cloud_cover"}
    reset = client.post("/chaos/reset")
    assert reset.status_code == 400
    assert "Unknown event 'reset'" in reset.json()["detail"]  # P1-02
    assert client.post("/swap", json={}).status_code == 404  # P1-03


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
    # P1-04. The normalizer has class constants and needs no private training data.
    legacy = AegisGridEnv.__new__(AegisGridEnv)
    obs = legacy._build_state(1, 55, 0.08)
    assert obs.shape == (3,)
    assert main.agent.actor.net[0].in_features == 7
    with pytest.raises(RuntimeError, match="shapes cannot be multiplied"):
        main.agent.select_action(obs, explore=False)
    assert isinstance(main.agent.select_action(np.zeros(7), explore=False), float)


def trajectory(seed, fee):
    np.random.seed(seed)
    env = AegisEnv()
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
    # P1-05. Characterize fee insensitivity, never infer model efficacy from this.
    low, high = [np.vstack([trajectory(seed, fee) for seed in range(10)])
                 for fee in (0.001, 0.05)]
    assert low.shape == high.shape == (480, 13)
    assert np.isfinite(low).all() and np.isfinite(high).all()
    delta = np.max(np.abs(low - high), axis=0)
    np.testing.assert_array_equal(delta[:-1], np.zeros(12))
    assert delta[-1] == pytest.approx(0.049)
    np.testing.assert_allclose(low[:, 9:12], np.tile([0.0842, 5000, 421], (480, 1)))
    print("480 paired steps, maximum absolute differences:", delta)
