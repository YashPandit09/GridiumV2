from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from detection import decisions
from evaluate_security import study
from lab import MANIFEST, replay


def test_disputed_meter_keeps_cloudy_day_power_demand_and_fails_closed_on_missing_score():
    seed = MANIFEST["seed"]
    cloud = replay("cloud", seed)
    disputed = replay("disputed", seed)
    assert [row["loadKWh"] for row in cloud] == [row["loadKWh"] for row in disputed]
    for run, expected in [(cloud, []), (disputed, ["capacity"])]:
        result = decisions(run, None)
        assert result[24]["reasons"] == expected
        assert all(item["score"] is None and not item["advisory"] for item in result)
        assert all(not item["reasons"] for index, item in enumerate(result) if index != 24)


def test_matched_orders_pending_escrow_recovery_gates_and_multiday_evaluation():
    report = study(held_out_seeds=[913, 301, 302])
    assert report["multiDay"]["dayCount"] == 3
    assert set(report["heldOutSeeds"]).isdisjoint(set(report["trainingSeeds"]) | set(report["validationSeeds"]))
    assert report["recoveryGateChecks"] == {
        "nonOperator": "review required",
        "staleFollowup": "review required",
        "unreconciled": "review required",
        "authorized": "released",
    }
    by_name = {r["scenario"]: r for r in report["runs"]}
    cloud, disputed, delivery = by_name["cloud"], by_name["disputed"], by_name["delivery"]
    # Matched order and physical demand across cloud control and disputed case.
    assert cloud["order"] == disputed["order"]
    assert cloud["physicalLoadKWh"] == disputed["physicalLoadKWh"]
    assert cloud["settlements"]["enforcement"]["postedWh"] == 100
    assert cloud["settlements"]["enforcement"]["conserved"] is True
    assert cloud["settlements"]["enforcement"]["finalEscrowWh"] == 0
    assert disputed["settlements"]["enforcement"]["conserved"] is True
    # Pending reconciliation must NOT record delivered energy or zero final escrow.
    assert delivery["enforced"] == "pending reconciliation"
    assert delivery["recoveryMode"] == "manual_review_required"
    assert delivery["settlements"]["enforcement"]["deliveredWh"] == 0
    assert delivery["settlements"]["enforcement"]["postedWh"] == 0
    assert delivery["settlements"]["enforcement"]["finalEscrowWh"] == 100
    assert delivery["settlements"]["enforcement"]["reconciled"] is False
    # All multi-day matched pairs preserve order parity and escrow on pending delivery.
    for pair in report["multiDay"]["matchedPairs"]:
        assert pair["orderMatched"] and pair["loadMatched"]
        assert pair["deliveryEnforcedPostedWh"] == 0
        assert pair["deliveryFinalEscrowWh"] == 100
