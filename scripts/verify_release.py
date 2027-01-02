"""Check release hashes against Git blobs, independent of checkout line endings."""
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def verify(manifest):
    base = manifest["baseRevision"]
    previous = manifest["previousCompatibleRevision"]
    for revision in (base, previous):
        if not re.fullmatch("[0-9a-f]{40}", revision):
            raise ValueError("Expected a full Git commit ID")
    git("merge-base", "--is-ancestor", previous, base)
    git("merge-base", "--is-ancestor", base, "HEAD")
    files = manifest["fileSha256"]
    migrations = {f"backend/db/{name}.sql" for name in manifest["schemaMigrations"]}
    required = {
        "Dockerfile", "compose.yaml", "LICENSE", manifest["walkthrough"],
        "requirements.txt", "ai-engine/requirements.txt", "requirements-lab.txt",
        "requirements-load.txt", "requirements-security.txt", "requirements-checks.txt",
        "backend/package-lock.json", "frontend/package-lock.json", "blockchain/package-lock.json",
    } | migrations
    if missing := required.difference(files):
        raise ValueError(f"Missing release hashes for {sorted(missing)}")
    for revision in (base, "HEAD"):
        for path, digest in files.items():
            blob = git("cat-file", "blob", f"{revision}:{path}")
            if sha256(blob).hexdigest() != digest:
                raise ValueError(f"Release hash mismatch for {revision}:{path}")
    head = git("rev-parse", "HEAD").decode().strip()
    return f"Verified {len(files)} release files at {base} and {head}"


if __name__ == "__main__":
    print(verify(json.loads((ROOT / "docs/release-manifest.json").read_text(encoding="utf-8"))))
