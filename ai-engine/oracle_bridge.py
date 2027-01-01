"""Opt-in local fee publisher. Run alongside the protected simulation and Hardhat node."""
import http.client
import json
import os
from pathlib import Path
import subprocess
import time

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


def read_market_state():
    conn = http.client.HTTPConnection("127.0.0.1", 8001, timeout=3)
    try:
        conn.request("GET", "/market-state",
                     headers={"X-Gridium-Service-Key": os.environ.get("ENGINE_SHARED_SECRET", "")})
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError(f"Engine returned HTTP {response.status}")
        return json.load(response)
    finally:
        conn.close()


if __name__ == "__main__":
    bridge = OracleBridge()
    while True:
        state = read_market_state()
        if not state["paused"]:
            bridge.push_telemetry(state)
        time.sleep(30)
