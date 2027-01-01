"""Phase 14 protocol checks: admission, paired estimates and published points."""
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "experiments"))

import report  # noqa: E402
import run  # noqa: E402
from evaluate_security import paired_cases  # noqa: E402


def test_paired_interval_is_repeatable_and_marks_zero_crossing():
    differences = list(enumerate([-1.0, 0.5, 2.0, -0.5]))
    first, second = report.paired(differences), report.paired(differences)
    assert first == second
    assert first["inconclusive"] and first["n"] == 4
    assert report.paired([(0, -2.0), (1, -2.0)])["inconclusive"] is False
    assert report.paired([]) == {"n": 0, "pairs": [], "inconclusive": True}


@pytest.mark.skipif(not shutil.which("node"), reason="Node is required for admission")
def test_enforcement_holds_the_disputed_transfer_without_touching_demand():
    cases = {c["scenario"]: c for c in paired_cases([14001])}
    disputed = cases["disputed"]
    assert disputed["observation"]["state"] == "eligible"
    assert disputed["observation"]["incorrectWh"] == 100
    assert disputed["enforcement"]["state"] == "held"
    assert disputed["enforcement"]["incorrectWh"] == 0
    assert disputed["observation"]["evidenceSha256"] == disputed["enforcement"]["evidenceSha256"]
    assert disputed["servedKwh"] == cases["cloud"]["servedKwh"]
    # A sensor fault with a valid trade is the recorded cost of enforcement.
    assert cases["battery"]["enforcement"]["falseHolds"] == 1
    for name in ("duplicate", "unauthorized"):
        assert cases[name]["observation"]["state"] == cases[name]["enforcement"]["state"] == "denied"
    assert cases["normal"]["enforcement"]["state"] == "eligible"


@pytest.mark.skipif(not (run.OUT / "summary.json").exists(), reason="No Phase 14 results")
def test_published_summary_rebuilds_from_raw_rows():
    import json
    published = json.loads((run.OUT / "summary.json").read_text(encoding="utf-8"))
    rebuilt = json.loads(json.dumps(report.build()))
    assert rebuilt == published
