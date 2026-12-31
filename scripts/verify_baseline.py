"""Check the imported files, optionally comparing a private original and backup."""
import argparse
import hashlib
import io
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
# The four scanner annotations identify Git revisions and aggregate SHA-256 checksums.
IMPORT = "a3a0f66a7e14dbe1fbe8ebe76251531c2fc07279"  # pragma: allowlist secret
SOURCE = "3234871315b079a8dd2a228eb462a4780e26ce40"  # pragma: allowlist secret


def git(folder, *args):
    return subprocess.check_output(["git", *args], cwd=folder)


def digest(contents):
    result = hashlib.sha256()
    for name, data in sorted(contents.items()):
        result.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
    return result.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    if bool(args.source) != bool(args.backup):
        parser.error("Supply both --source and --backup for the private comparison")

    archive = git(ROOT, "-c", "core.autocrlf=false", "archive", "--format=zip", IMPORT)
    with zipfile.ZipFile(io.BytesIO(archive)) as snapshot:
        files = {name: snapshot.read(name) for name in snapshot.namelist()
                 if not name.endswith("/") and not name.startswith("docs/")}
    print(f"Imported files: {len(files)} SHA-256 {digest(files)}")
    if len(files) != 81 or digest(files) != "f6fd0c3fd906fdfce2f85ebad52ad4424dbcdc6a17c88ffdf3030d39344e8121":  # pragma: allowlist secret
        raise SystemExit("Imported snapshot does not match the recorded baseline")
    if not args.source:
        print("External source and backup comparison skipped")
        return

    if git(args.source, "rev-parse", "HEAD").decode().strip() != SOURCE:
        raise SystemExit("Source revision differs")
    if args.source.resolve() == args.backup.resolve():
        raise SystemExit("Choose a separate backup")
    names = git(args.source, "ls-files", "-co", "--exclude-standard", "-z").decode().split("\0")
    originals = {name: (args.source / name).read_bytes() for name in names
                 if name and not Path(name).name.startswith("~$")}
    backup = {path.relative_to(args.backup).as_posix(): path.read_bytes()
              for path in args.backup.rglob("*") if path.is_file()}
    if originals != backup or len(originals) != 94:
        raise SystemExit("Original and backup inventory or contents differ")
    if digest(backup) != "82928095a9b648b254d45cdec5f5600ae571a2beee739b41daeb655e956a2446":  # pragma: allowlist secret
        raise SystemExit("External files differ from the recorded comparison")
    if any(originals.get(name) != data for name, data in files.items()):
        raise SystemExit("Imported content differs from source")
    print(f"External files: {len(backup)} SHA-256 {digest(backup)}")
    print(f"Matched source HEAD {SOURCE}, backup and imported content")


if __name__ == "__main__":
    main()
