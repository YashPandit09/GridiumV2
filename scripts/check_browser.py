"""Check the production build in an isolated, short-lived loopback lab."""
import errno
import os
from pathlib import Path
import socket
import subprocess
import sys
import time


def main():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import app

    for key in ("RENDER", "IS_RENDER"):
        os.environ.pop(key, None)
    os.environ.setdefault("PORT", "18100")
    os.environ.setdefault("AI_PORT", "18101")
    with app.running(prod=True) as (jobs, children):
        url = f"http://{app.LOCAL}:{jobs[1][2]}"
        subprocess.run(["node", "frontend/scripts/check-ui.mjs", "--live-url", url],
                       cwd=app.ROOT, check=True, timeout=180)
        subprocess.run(["node", "frontend/scripts/check-stream.mjs", url, "--day"],
                       cwd=app.ROOT, check=True, timeout=90)
        app.check_children(children)
    # A closed TCP connection may still be in TIME_WAIT on Windows.
    # Check for listeners without trying to take exclusive ownership of the port.
    for name, host, port, *_ in jobs:
        deadline = time.monotonic() + 12
        while True:
            with socket.socket() as probe:
                probe.settimeout(4)
                result = probe.connect_ex((host, port))
            if children[name].poll() is not None and result == errno.ECONNREFUSED:
                break
            if time.monotonic() >= deadline:
                raise RuntimeError(f"{name} still reachable or running (connect result {result})")
            time.sleep(0.2)
    print("PASS browser lab cleanup")


if __name__ == "__main__":
    main()
