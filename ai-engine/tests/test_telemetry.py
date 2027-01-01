from datetime import datetime, timedelta
from pathlib import Path
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


@pytest.fixture
def paused():
    main.app.state.paused = True
    try:
        with TestClient(main.app) as client:
            yield client
    finally:
        main.app.state.paused = False


def test_same_snapshot_everywhere_through_reset(paused):
    assert paused.get("/tick").status_code == 503
    previous = None
    first_physics = main.app.state.simulation.env.physics
    with paused.websocket_connect("/ws") as ws:
        for step in range(1, 50):
            tick = paused.post("/step").json()
            assert tick == ws.receive_json()
            for route in ("/tick", "/nodes", "/state"):
                assert paused.get(route).json() == tick
            assert tick["step"] == step
            assert tick["eventId"] == f"{tick['runId']}:{step}"
            assert tick["episode"] == (step - 1) // 48 + 1
            assert tick["episodeStep"] == (step - 1) % 48 + 1
            sim_time = datetime.fromisoformat(tick["simTime"])
            assert sim_time.hour + sim_time.minute / 60 == tick["hour"]
            if previous:
                assert sim_time - previous == timedelta(minutes=30)
            previous = sim_time
            nodes = tick["nodes"]
            assert sorted(n["nodeId"] for n in nodes) == list(range(15))
            for field, total in (("generationKW", "generation"), ("loadKW", "gridLoad")):
                assert abs(sum(n[field] for n in nodes) - tick[total]) <= 0.080001
            assert sum(n["socPct"] for n in nodes) / 15 == pytest.approx(tick["batterySoc"], abs=.000501)
            if step == 48:
                assert main.app.state.simulation.env.physics is not first_physics
                assert tick["episodeStep"] == 48
                for node, prior in zip(nodes, first_physics.nodes):
                    assert prior.items() <= node.items()


def test_snapshot_independent_of_physics():
    env = main.AegisEnv()
    env.reset()
    info = env.step([0.01])[-1]
    before = info["nodes"][0].copy()
    env.physics.nodes[0]["battery_soc"] = -1
    assert info["nodes"][0] == before


def test_command_contract(paused):
    tick = paused.post("/step").json()
    sim = main.app.state.simulation
    for name in ("cloud_cover", "peak_demand", "malicious_actor", "delivery_fail", "reset"):
        payload = dict(type=name, commandId=name, expectedRunId=tick["runId"])
        response = paused.post("/chaos", json=payload)
        assert response.status_code == 200
        assert response.json() == dict(event=name, commandId=name, runId=tick["runId"],
                                       effectiveStep=2, status="cleared" if name == "reset" else "injected")
        physics = sim.env.physics
        if name == "delivery_fail":
            assert physics._chaos_cloud and physics._chaos_peak
            assert physics._chaos_malicious is not None and physics._slashed_nodes
    assert not physics._chaos_cloud and not physics._chaos_peak
    assert physics._chaos_malicious is None and not physics._slashed_nodes
    assert paused.post("/step").json()["slashEvents"] == []
    assert paused.post("/chaos", json=payload).json() == response.json()
    for change in (dict(type="peak_demand"), dict(expectedRunId="old")):
        assert paused.post("/chaos", json={**payload, **change}).status_code == 409
    assert paused.post("/chaos/invalid").status_code == 400
    assert paused.post("/chaos/delivery_fail").status_code == 200
    assert len(paused.post("/step").json()["slashEvents"]) == 1
    assert paused.post("/step").json()["slashEvents"] == []
    assert paused.post("/chaos/cloud_cover").status_code == 200
    assert paused.post("/chaos/reset").json()["event"] == "reset"
    assert not physics._chaos_cloud


def test_path_commands_honor_run_and_retry_identity(paused):
    run = paused.post("/step").json()["runId"]
    physics = main.app.state.simulation.env.physics
    identity = {"expectedRunId": run, "commandId": "path-reset"}
    assert paused.post("/chaos/cloud_cover", json={**identity, "commandId": "cloud"}).is_success
    assert paused.post("/chaos/reset", json={**identity, "expectedRunId": "old"}).status_code == 409
    assert physics._chaos_cloud
    result = paused.post("/chaos/reset", json=identity).json()
    assert result["commandId"] == "path-reset" and result["status"] == "cleared"
    assert not physics._chaos_cloud
    assert paused.post("/chaos/cloud_cover").is_success
    assert paused.post("/chaos/reset", json=identity).json() == result
    assert physics._chaos_cloud


def test_recent_ticks_are_bounded_and_run_scoped(paused):
    ticks = [paused.post("/step").json() for _ in range(12)]
    params = {"runId": ticks[0]["runId"], "after": 1, "before": 12}
    assert paused.get("/internal/ticks", params=params).json() == ticks[-8:-1]
    assert paused.get("/internal/ticks", params={**params, "runId": "other"}).status_code == 409
    assert paused.get("/internal/ticks", params={**params, "after": 10}).json() == [ticks[10]]
