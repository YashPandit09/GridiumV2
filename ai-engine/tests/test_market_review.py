"""Regression cases from the phase 4 acceptance review."""
import json
from pathlib import Path
import sys

import pytest
from fastapi.testclient import TestClient
from starlette.datastructures import State

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main
from dispatch import default_household_accounts
from market import MarketError, SimulatedMarket


def order(market, key, **changes):
    return market.execute_swap(**(dict(
        command_id=str(key), expected_run_id=market.run_id, step=1, current_step=1,
        fee_bps=134, amount_in=10, min_amount_out=0, side="energy_to_stable", node_id=0,
    ) | changes))


def test_display_eviction_does_not_evict_orders_or_deliveries():
    m = SimulatedMarket(initial_accounts=default_household_accounts(1))
    first = order(m, 0)
    for i in range(1, 515):
        assert order(m, i)["status"] == "filled"
        assert order(m, -i, node_id=None)["status"] == "rejected"
    assert len({d["deliveryId"] for d in m.deliveries}) == 515
    assert len(m.ledger_snapshot(2)["orders"]) == 2
    before = m.accounts[0].copy()
    assert order(m, 0) == first == m.get_order("0")
    with pytest.raises(MarketError):
        order(m, 0, amount_in=11)
    assert m.accounts[0] == before
    assert m.asset_totals() == m.initial_totals
    assert m.ledger_snapshot()["fillCount"] == 515


def test_unknown_survives_retries_and_blocks_reset():
    m = SimulatedMarket(initial_accounts=default_household_accounts(1))
    assert order(m, 1, simulate_unknown=True)["status"] == "unknown"
    with pytest.raises(MarketError):
        m.reset()
    assert order(m, 1)["status"] == "unknown"
    assert m.reconcile("1")["status"] == "rejected"
    assert order(m, 1)["status"] == "rejected"
    assert not m.fills
    m.reset(run_id="next")


def test_quote_terms_are_binding():
    m = SimulatedMarket(initial_accounts=default_household_accounts(1))
    q = m.create_quote("energy_to_stable", 10, 134, step=1, min_amount_out=1)
    for i, changes in enumerate([dict(step=2), dict(step=2, current_step=2),
                                 dict(fee_bps=500), dict(min_amount_out=0)]):
        terms = dict(quote_id=q["quoteId"], min_amount_out=1) | changes
        assert order(m, i, **terms)["status"] == "rejected"
    assert not m.fills
    assert order(m, 10)["status"] == "filled"
    assert order(m, 11, quote_id=q["quoteId"], min_amount_out=1)["status"] == "rejected"


def test_api_uses_only_funded_wallet_and_preserves_snapshot(monkeypatch):
    monkeypatch.setattr(main.app, "state", State({"paused": True}))
    with TestClient(main.app) as client:
        tick = client.post("/step").json()
        sim = main.app.state.simulation
        before = sim.obs.copy()
        terms = dict(side="energy_to_stable", amountIn=1000)
        q = client.post("/quote", json=terms).json()
        body = dict(terms, expectedRunId=tick["runId"], step=q["step"],
                    commandId="manual", quoteId=q["quoteId"], minAmountOut=1)
        for invalid in [{}, dict(nodeId=0), dict(nodeId=15, amountIn=True),
                        dict(nodeId=15, commandId="disp-1")]:
            assert client.post("/swap", json=body | invalid).status_code >= 400
        body["nodeId"] = 15
        state = client.get("/market-state").json()
        result = client.post("/swap", json=body).json()
        assert result["status"] == "filled"
        assert client.get("/tick").json() == tick
        assert client.get("/market-state").json()["marketRevision"] == state["marketRevision"] + 1
        assert sim.env.market.accounts[15]["energyWh"] == 99000
        assert sim.env.market.asset_totals() == sim.env.market.initial_totals
        assert (sim.obs != before).any()


def test_bad_ledger_keeps_physics_alive_across_rollover():
    sim = main.Simulation()
    sim.env.market.energy_wh = 0
    for _ in range(50):
        sim.advance(manual=True)
        assert json.loads(sim.record)["dispatchSummary"]["fillsExecuted"] == 0
    assert sim.env.market.halted
    assert json.loads(sim.record)["settlementMode"] == "unavailable"
    with pytest.raises(MarketError):
        sim.env.market.create_quote("energy_to_stable", 10, 134, step=50)
