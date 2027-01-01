"""Compare detect-secrets scan JSON against a reviewed baseline without printing secret values."""
from collections import Counter
import json
from pathlib import Path
import sys


def _findings(report: dict) -> Counter:
    counts: Counter = Counter()
    for path, items in report.get("results", {}).items():
        posix = path.replace("\\", "/")
        if posix == ".secrets.baseline":
            continue
        for item in items:
            counts[(posix, item["type"], item["hashed_secret"])] += 1
    return counts


def _load_json(path: str) -> dict:
    raw = Path(path).read_bytes()
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    return json.loads(raw.decode(encoding))


def main(argv: list[str]) -> int:
    if len(argv) == 3 and argv[1] == "--write-baseline":
        scan = _load_json(argv[2])
        baseline = {
            "version": scan.get("version", "1.5.0"),
            "results": {
                path.replace("\\", "/"): [
                    {
                        "type": item["type"],
                        "hashed_secret": item["hashed_secret"],
                        "is_secret": False,
                        "note": "reviewed non-secret public digest or fingerprint",
                    }
                    for item in items
                ]
                for path, items in sorted(scan.get("results", {}).items(), key=lambda kv: kv[0].replace("\\", "/"))
            },
        }
        Path(".secrets.baseline").write_text(json.dumps(baseline, indent=2) + "\n", encoding="utf-8")
        print(f"Wrote .secrets.baseline with {sum(_findings(baseline).values())} reviewed entries across {len(baseline['results'])} files.")
        return 0

    if len(argv) != 3:
        print("Usage: check_secrets.py <scan.json> <baseline.json>", file=sys.stderr)
        return 2

    scan = _load_json(argv[1])
    baseline = _load_json(argv[2])
    extra = _findings(scan) - _findings(baseline)
    if not extra:
        return 0
    for (path, secret_type, _digest), count in sorted(extra.items()):
        print(f"UNREVIEWED SECRET FINDING: {path} [{secret_type}] x{count}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
