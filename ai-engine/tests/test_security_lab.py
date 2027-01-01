from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from detection import decisions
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
