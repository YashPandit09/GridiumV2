"""Crash boundaries for the engine's economic checkpoint."""
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main


def test_recovery_and_late_request(tmp_path):
    path = tmp_path / "receipts.sqlite"

    def open_writer():
        sim = main.Simulation()
        sim.journal = main.Journal(path, sim)
        return sim

    sim = open_writer()
    sim.advance()
    quote = sim.quote(main.QuoteRequest(side="energy_to_stable", amountIn=100))
    request = main.SwapRequest(side=quote["side"], amountIn=100, minAmountOut=0, commandId="T17",
                               step=1, expectedRunId=sim.run, quoteId=quote["quoteId"], nodeId=15)
    sim.command(main.Command(type="peak_demand"))
    receipt = sim.swap(request)
    sim.journal.db.close()
    resumed = open_writer()
    assert resumed.run == sim.run
    assert resumed.swap(request) == receipt
    assert resumed.env.market.accounts == sim.env.market.accounts
    assert resumed.env.market.deliveries == sim.env.market.deliveries
    sim.journal = None
    sim.advance()
    resumed.advance()
    assert resumed.env.market.accounts == sim.env.market.accounts
    assert resumed.env.physics.nodes == sim.env.physics.nodes
    missing = request.model_copy(update={"commandId": "T18"})
    assert resumed.swap(missing, reconcile_only=True)["status"] == "rejected"
    resumed.journal.db.close()
    final = open_writer()
    with pytest.raises(main.HTTPException) as exc:
        final.swap(missing)
    assert exc.value.status_code == 422
    assert final.env.market.accounts == sim.env.market.accounts
    final.journal.db.close()

def test_protected_websocket_requires_service_credential(monkeypatch):
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect
    from secrets import token_hex
    key = token_hex(32)
    monkeypatch.setattr(main, "ENGINE_SHARED_SECRET", key)
    with TestClient(main.app) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws"):
                pytest.fail("Missing credential accepted")
        with client.websocket_connect("/ws", headers={"x-gridium-service-key": key}):
            pass
