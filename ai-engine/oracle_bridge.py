"""Opt-in local fee publisher. Run alongside the protected simulation and Hardhat node."""
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


class OracleBridge:
    def push_telemetry(self, state):
        requested = state["feeBps"]
        if type(requested) is not int or not 10 <= requested <= 500:
            raise ValueError("Fee outside policy bounds")
        print(json.dumps({"requested": requested, "step": state["step"]}), flush=True)
        result = subprocess.run(["node", str(ROOT / "blockchain/scripts/fee.js"), str(requested)],
                                check=True, capture_output=True, text=True, timeout=25)
        confirmed = json.loads(result.stdout)
        print(json.dumps(confirmed), flush=True)
        return confirmed


if __name__ == "__main__":
    bridge = OracleBridge()
    while True:
        req = Request("http://127.0.0.1:8001/market-state",
                      headers={"X-Gridium-Service-Key": os.environ.get("ENGINE_SHARED_SECRET","")})
        # The URL is a fixed loopback http address.
        with urlopen(req, timeout=3) as response:  # nosec B310
            state = json.load(response)
        if not state["paused"]:
            bridge.push_telemetry(state)
        time.sleep(30)
