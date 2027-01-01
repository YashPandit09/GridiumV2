"""Frozen thresholds, physical continuity and replayable control cases."""
import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import breaker
import main


@pytest.mark.parametrize("price,paused", [(91, False), (90, True), (89, True)])
def test_frozen_threshold(price, paused):
    policy = breaker.initial()
    fill = dict(step=1, commandId="sale", side="energy_to_stable", amountIn=1000,
                newEnergyReserveWh=1000, newStableReserveMinor=1000 * price)
    assert breaker.observe(policy, fill, 1000, 100000) is paused
    assert (policy["state"] == "paused") is paused
    assert len(policy["history"]) == int(paused)


def test_window_reset():
    policy = breaker.initial()
    fill = dict(step=1, commandId="tiny", side="energy_to_stable", amountIn=999,
                newEnergyReserveWh=1000, newStableReserveMinor=80000)
    assert not breaker.observe(policy, fill, 1000, 100000)
    assert not breaker.observe(policy, dict(fill, step=2, commandId="next"), 1000, 80000)


def scenario(name):
    sim = main.Simulation()
    sim.run = "00000013-" + name
    sim.seed = 13
    sim.obs, _ = sim.env.reset(seed=13, options={"run_id": sim.run})
    sim.advance(manual=True)
    return sim


def sale(sim, node, wh, key):
    return sim.env.market.execute_swap(command_id=key, expected_run_id=sim.run,
            side="energy_to_stable", amount_in=wh, min_amount_out=1, fee_bps=134,
            current_step=sim.step, step=sim.step, node_id=node)


def review(sim, action, fresh=True, actor="operator:drill", **kwargs):
    return breaker.decide(sim, action, dict(runId=sim.run, reason="Obligations verified" if action=="resume" else "Review obligations",
                          version=len(sim.env.market.policy["history"]), **kwargs), actor, fresh)


def test_scoped_control():
    sim = scenario("scoped")
    review(sim, "restrict", nodeId=0)
    assert sale(sim, 0, 100, "affected")["status"] == "rejected"
    assert sale(sim, 1, 100, "unrelated")["status"] == "filled"
    review(sim, "recover")
    assert sale(sim, 0, 100, "still-held")["status"] == "rejected"
    review(sim, "resume")
    assert sale(sim, 0, 100, "restored")["status"] == "filled"


def test_cases(tmp_path):
    evidence = {}
    for broad in [False, True]:
        name = "market" if broad else "planned-discharge"
        sim = scenario(name)
        market = sim.env.market
        sizes = [75000]*4 if broad else [4000]*5
        receipts = [sale(sim, i if broad else 0, size, "sale-"+str(i)) for i, size in enumerate(sizes)]
        assert all(r["status"] == "filled" for r in receipts)
        assert sale(sim, 3 if broad else 0, sizes[-1], receipts[-1]["commandId"]) == receipts[-1]
        assert len(market.policy["history"]) == int(broad)
        assert breaker.blocked(market.policy) is broad
        probe = sale(sim, 6, 100, "probe")
        assert probe["status"] == ("rejected" if broad else "filled")
        gross = sum(a["energyWh"] for a in market.accounts.values()) * market.spot_price / 1000
        sim.env.market_paused = breaker.blocked(market.policy)
        sim.advance(manual=True)
        truth = sim.env.last_truth
        assert truth["requested_load_kwh"] > 0 and truth["unserved_kwh"] >= 0
        if broad:
            assert sim.env.last_dispatch["fillsExecuted"] == 0
            path = tmp_path / "journal.db"
            sim.journal = main.Journal(path, sim)
            sim.journal.save(sim, tick=True)
            assert sim.journal.page(0)[0]["command"]["decision"]["state"] == "paused"
            sim.journal.db.close()
            restored = main.Simulation()
            journal = main.Journal(path, restored)
            assert restored.env.market.policy == market.policy and restored.env.market_paused
            journal.db.close()
            with pytest.raises(ValueError):
                review(sim, "resume")
            with pytest.raises(ValueError):
                review(sim, "recover", fresh=False)
            with pytest.raises(ValueError):
                review(sim, "recover", actor="analyst:lab")
            market.pending.add("unresolved")
            with pytest.raises(ValueError):
                review(sim, "recover")
            market.pending.clear()
            review(sim, "recover")
            review(sim, "resume")
        evidence[name] = dict(history=market.policy["history"], grossAtSpotUSDC=gross,
            submitted=len(sizes)+1, rejected=int(probe["status"]=="rejected"), delayed=0,
            falseRestrictions=int(not broad and probe["status"]=="rejected"),
            servedKwh=sim.served_kwh, unmetKwh=truth["unserved_kwh"],
            volumeWh=sum(sizes), deliveries=[r["deliveryId"] for r in receipts])
    if os.getenv("BREAKER_REPORT"):
        Path(os.environ["BREAKER_REPORT"]).write_text(json.dumps(evidence, indent=2)+"\n", encoding="utf8")
