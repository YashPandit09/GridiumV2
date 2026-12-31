"""Phase 4 tests for integer quotes, simulated settlement, idempotency, and fee-responsive dispatch."""
import json
from pathlib import Path
import sys

import numpy as np
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from aegis_env import AegisEnv
from dispatch import clear_household_dispatch, default_household_accounts
import main
from market import (
    ENERGY_SCALE,
    INITIAL_ENERGY_WH,
    INITIAL_STABLE_MINOR,
    STABLE_SCALE,
    MarketError,
    SimulatedMarket,
    legacy_solidity_stable_to_energy,
    quote_swap,
)

ROOT = Path(__file__).resolve().parents[2]
QUOTES_FIXTURE = ROOT / "fixtures" / "quotes.json"


def _load_quotes():
    return json.loads(QUOTES_FIXTURE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", _load_quotes()["cases"], ids=lambda c: c["name"])
def test_quote_fixtures_exact_integer(case):
    q = quote_swap(
        case["energyReserveWh"],
        case["stableReserveMinor"],
        case["side"],
        case["amountIn"],
        case["feeBps"],
    )
    for key, expected in case["expected"].items():
        assert q[key] == expected, f"{case['name']} field {key}: got {q[key]}, expected {expected}"
    old_k = case["energyReserveWh"] * case["stableReserveMinor"]
    new_k = q["newEnergyReserveWh"] * q["newStableReserveMinor"]
    assert new_k >= old_k


def test_legacy_discrepancy_regression_fixture():
    data = _load_quotes()["legacyDiscrepancy"]
    legacy_sol = legacy_solidity_stable_to_energy(5000, 421, 10, 134)
    assert legacy_sol == data["legacySolidityRawOutput"] == 117
    target = quote_swap(5_000 * ENERGY_SCALE, 421 * STABLE_SCALE, "stable_to_energy", 10 * STABLE_SCALE, 134)
    assert target["amountOut"] == data["targetIntegerOutputWh"] == 114_490
    # Legacy UI bug swapped reserves: (421 * 10) / (5000 + 10) ~= 0.840.
    assert round((421 * 10) / (5000 + 10), 3) == data["legacyUiBugOutput"]


def test_quote_bounds_and_zero_output_rejections():
    with pytest.raises(MarketError, match="fee_bps"):
        quote_swap(INITIAL_ENERGY_WH, INITIAL_STABLE_MINOR, "stable_to_energy", 10_000_000, 9)
    with pytest.raises(MarketError, match="fee_bps"):
        quote_swap(INITIAL_ENERGY_WH, INITIAL_STABLE_MINOR, "stable_to_energy", 10_000_000, 501)
    with pytest.raises(MarketError, match="amount_in"):
        quote_swap(INITIAL_ENERGY_WH, INITIAL_STABLE_MINOR, "stable_to_energy", 0, 134)
    with pytest.raises(MarketError, match="zero output"):
        quote_swap(INITIAL_ENERGY_WH, INITIAL_STABLE_MINOR, "stable_to_energy", 10, 134)
    with pytest.raises(MarketError, match="side"):
        quote_swap(INITIAL_ENERGY_WH, INITIAL_STABLE_MINOR, "invalid", 10_000_000, 134)


def test_simulated_market_transitions_idempotency_and_unknown():
    mkt = SimulatedMarket(run_id="r1", initial_accounts={0: {"energyWh": 50_000, "stableMinor": 15_000_000}})
    q = mkt.create_quote("stable_to_energy", 10_000_000, 134, step=1)
    assert mkt.energy_wh == INITIAL_ENERGY_WH
    assert mkt.stable_minor == INITIAL_STABLE_MINOR

    # Slippage rejection leaves balances and reserves untouched.
    bad = mkt.execute_swap(
        command_id="slip-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=q["amountOut"] + 1, fee_bps=134,
        current_step=1, step=1, node_id=0, quote_id=q["quoteId"],
    )
    assert bad["status"] == "rejected"
    assert mkt.energy_wh == INITIAL_ENERGY_WH
    assert mkt.accounts[0]["stableMinor"] == 15_000_000

    # Expired quote leaves balances untouched.
    exp = mkt.execute_swap(
        command_id="exp-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=0, fee_bps=134,
        current_step=q["expiresAtStep"] + 1, step=1, node_id=0, quote_id=q["quoteId"],
    )
    assert exp["status"] == "expired"
    assert mkt.energy_wh == INITIAL_ENERGY_WH

    # Interrupted confirmation enters unknown state without moving balances.
    unk = mkt.execute_swap(
        command_id="unk-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=0, fee_bps=134,
        current_step=1, step=1, node_id=0, simulate_unknown=True,
    )
    assert unk["status"] == "unknown"
    assert mkt.get_order("unk-1")["status"] == "unknown"
    assert mkt.energy_wh == INITIAL_ENERGY_WH

    # Valid fill updates reserves and account once; retry returns identical fill.
    fill = mkt.execute_swap(
        command_id="ok-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=q["amountOut"], fee_bps=134,
        current_step=1, step=1, node_id=0, quote_id=q["quoteId"],
    )
    assert fill["status"] == "filled"
    assert fill["amountOut"] == 114_490
    assert mkt.energy_wh == 5_000_000 - 114_490
    assert mkt.stable_minor == 421_000_000 + 10_000_000
    assert mkt.accounts[0]["stableMinor"] == 5_000_000
    assert mkt.accounts[0]["energyWh"] == 50_000 + 114_490
    assert len(mkt.ledger_snapshot()["deliveries"]) == 1

    # Duplicate command ID returns exact original result without mutating balances.
    retry = mkt.execute_swap(
        command_id="ok-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=q["amountOut"], fee_bps=134,
        current_step=1, step=1, node_id=0, quote_id=q["quoteId"],
    )
    assert retry == fill
    assert mkt.energy_wh == 5_000_000 - 114_490

    # Same command ID with different terms raises 409 conflict.
    with pytest.raises(MarketError) as exc_info:
        mkt.execute_swap(
            command_id="ok-1", expected_run_id="r1", side="stable_to_energy",
            amount_in=9_000_000, min_amount_out=0, fee_bps=134,
            current_step=1, step=1, node_id=0,
        )
    assert exc_info.value.status_code == 409

    # Insufficient household funds rejected without changing reserves.
    poor = mkt.execute_swap(
        command_id="poor-1", expected_run_id="r1", side="stable_to_energy",
        amount_in=10_000_000, min_amount_out=0, fee_bps=134,
        current_step=1, step=1, node_id=0,
    )
    assert poor["status"] == "rejected"
    assert "Insufficient stable" in poor["reason"]


def test_fee_threshold_moves_flexible_household_not_inflexible():
    truth = {
        "unserved_kwh": 1.0,
        "spill_kwh": 0.0,
        "nodes": [{
            "nodeId": 0,
            "requested_load_kwh": 2.0,
            "unserved_kwh": 1.0,
            "spill_kwh": 0.0,
        }],
    }
    # WTP lies strictly between executable effective price at 10 bps (~84,303) and 500 bps (~88,653).
    wtp = [86_000]
    m_low = SimulatedMarket(run_id="low", initial_accounts=default_household_accounts(1))
    m_high = SimulatedMarket(run_id="high", initial_accounts=default_household_accounts(1))
    d_low = clear_household_dispatch(truth, m_low, fee_bps=10, step=1, flexible_fraction=0.5, wtp_micro_per_kwh=wtp)
    d_high = clear_household_dispatch(truth, m_high, fee_bps=500, step=1, flexible_fraction=0.5, wtp_micro_per_kwh=wtp)
    assert d_low["fillsExecuted"] == 1
    assert d_high["fillsExecuted"] == 0
    assert m_low.energy_wh < m_high.energy_wh
    assert d_low["unmetAfterMarketKwh"] < d_high["unmetAfterMarketKwh"]

    # Inflexible household produces identical outcomes at both fees.
    i_low = SimulatedMarket(run_id="ilow", initial_accounts=default_household_accounts(1))
    i_high = SimulatedMarket(run_id="ihigh", initial_accounts=default_household_accounts(1))
    di_low = clear_household_dispatch(truth, i_low, fee_bps=10, step=1, flexible_fraction=0.0, wtp_micro_per_kwh=wtp)
    di_high = clear_household_dispatch(truth, i_high, fee_bps=500, step=1, flexible_fraction=0.0, wtp_micro_per_kwh=wtp)
    assert di_low["fillsExecuted"] == di_high["fillsExecuted"] == 0
    assert i_low.energy_wh == i_high.energy_wh == INITIAL_ENERGY_WH
    assert di_low["unmetAfterMarketKwh"] == di_high["unmetAfterMarketKwh"] == 1.0


def test_engine_quote_swap_retry_conflict_and_ledger():
    main.app.state.paused = True
    try:
        with TestClient(main.app) as client:
            tick = client.post("/step").json()
            assert tick["settlementMode"] == "simulated"
            q = client.post("/quote", json={"side": "stable_to_energy", "amountIn": 10_000_000})
            assert q.status_code == 200
            qd = q.json()
            assert qd["status"] == "quoted"

            body = {
                "commandId": "api-swap-1",
                "expectedRunId": tick["runId"],
                "side": "stable_to_energy",
                "amountIn": 10_000_000,
                "minAmountOut": qd["amountOut"],
                "step": tick["step"],
                "nodeId": 15, "quoteId": qd["quoteId"],
            }
            fill = client.post("/swap", json=body)
            assert fill.status_code == 200
            fd = fill.json()
            assert fd["status"] == "filled"
            assert client.get("/swap/api-swap-1").json() == fd
            assert client.post("/swap", json=body).json() == fd
            assert client.post("/swap", json={**body, "amountIn": 9_000_000}).status_code == 409
            assert client.get("/market-state").json()["energyReserveWh"] == fd["newEnergyReserveWh"]
            assert any(o["commandId"] == "api-swap-1" for o in client.get("/market-ledger").json()["orders"])
    finally:
        main.app.state.paused = False


def test_aegis_env_responds_to_fee_when_flexible():
    low = AegisEnv(flexible_fraction=0.5)
    high = AegisEnv(flexible_fraction=0.5)
    low.reset(seed=5)
    high.reset(seed=5)
    low_res, high_res = [], []
    for _ in range(48):
        _, _, _, _, info_l = low.step([0.001])
        _, _, _, _, info_h = high.step([0.05])
        low_res.append([info_l["energyWh"], info_l["stableMinor"], info_l["reward"]])
        high_res.append([info_h["energyWh"], info_h["stableMinor"], info_h["reward"]])
    assert not np.array_equal(np.array(low_res), np.array(high_res))


def test_episode_rollover_preserves_market_without_dispatch_id_conflict():
    main.app.state.paused = True
    try:
        with TestClient(main.app) as client:
            steps = [client.post("/step").json()["step"] for _ in range(120)]
            assert steps == list(range(1, 121))
            orders = client.get("/market-ledger?limit=500").json()["orders"]
            assert len(orders) > 0
            assert max(o["step"] for o in orders) > 48
    finally:
        main.app.state.paused = False
