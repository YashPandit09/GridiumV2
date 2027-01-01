"""Offline scenario runner. Rebuild each run from its seed to reset state."""
import json
from pathlib import Path
from scenarios import build_day_scenario

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((ROOT / "fixtures/scenarios.json").read_text())
FLAGS = ("unique", "enrolled", "consistent", "authorized", "verified", "delivered", "available")


def replay(name, seed):
    change = MANIFEST["scenarios"][name]
    start = MANIFEST["interval"]
    weather = {start: [change["weather"]], start + 1: ["reset"]} if "weather" in change else {}
    day = build_day_scenario(seed, events=weather)
    node = MANIFEST["node"]
    capacity = day["households"][node]["solarCapacityKw"]
    previous = day["households"][node]["initialSocPct"]
    rows = []
    volumes = []
    for step in day["intervals"]:
        index = step["index"]
        measurement = step["reported"]["nodes"][node]
        power = min(MANIFEST["capacityKW"], measurement["generationKW"] * MANIFEST["capacityKW"] / capacity)
        obs = dict.fromkeys(FLAGS, True)
        obs.update(generationKW=power, soc=measurement["socPct"], age=0, volume=0, priceRatio=1)
        if index == start:
            obs.update({k:v for k,v in change.items() if k != "weather"})
        volumes.append(obs["volume"])
        obs["features"] = [obs["generationKW"]/6, abs(obs["soc"]-previous), obs["age"], sum(volumes[-2:])]
        previous = obs["soc"]
        rows.append({"id":f"{name}-{seed}-{node}-{index}", "observation":obs,
                     "loadKWh":measurement["loadKW"] * 0.5})
    return rows
