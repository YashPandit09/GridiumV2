"""Replay the frozen experiment in temporary storage without overwriting the archive."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import report
import run


def verify():
    archive = run.OUT
    summary = json.loads((archive / "summary.json").read_text(encoding="utf-8"))
    if json.loads(json.dumps(report.build(), allow_nan=False)) != summary:
        raise ValueError("Published summary differs from archived rows")
    manifest = json.loads((archive.parents[1] / "manifest.json").read_text(encoding="utf-8"))
    if set(manifest["rerun"]["excluded"]) != set(run.TIMING):
        raise ValueError("Replay exclusion list changed")
    expected = report.read_rows(archive / "controller.ndjson.gz")
    security = report.read_rows(archive / "security.ndjson.gz")
    with TemporaryDirectory() as folder:
        try:
            run.OUT = Path(folder)
            controller = run.sandbox_policy()
        finally:
            run.OUT = archive
        env = run.AegisEnv(flexible_fraction=0.30)
        count = 0
        for scenario in manifest["environments"]:
            seeds = list(manifest["seeds"])
            if scenario in manifest["extendedEnvironments"]:
                seeds.extend(manifest["extensionSeeds"])
            for row in run.episodes(env, controller, scenario, seeds):
                if count >= len(expected) or run.comparable(row) != run.comparable(expected[count]):
                    raise ValueError(f"Mismatch at {scenario}, seed {row['seed']}, {row['policy']}")
                count += 1
        if count != len(expected):
            raise ValueError("Unexpected archived controller rows")
        if json.loads(json.dumps(list(run.paired_cases(manifest["seeds"])))) != security:
            raise ValueError("Security fixtures diverged")
    print(f"Matched summary, {count} controller days and {len(security)} security cases")


if __name__ == "__main__":
    verify()
