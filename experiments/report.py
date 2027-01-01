"""Rebuild summary.json and results.md from the raw Phase 14 files only."""
import csv
import gzip
import json
from collections import defaultdict
from pathlib import Path
from statistics import mean, median

import numpy as np

from run import EXTENSION, OUT, POLICIES, SCENARIOS, SEEDS, interval

CANDIDATES = POLICIES[1:]
PRIMARY = "unmetAfterMarketKwh"
MODES = ("observation", "enforcement")
COSTS = ("incorrectWh", "validDelayed", "validDenied", "falseHolds", "escrowWh", "postedWh")


def read_rows(path):
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        return [json.loads(line) for line in handle]


def paired(differences):
    """differences: list of (seed, candidate - baseline)."""
    values = [d for _, d in differences]
    if not values:
        return {"n": 0, "pairs": [], "inconclusive": True}
    low, high = interval(values)
    return {"n": len(values), "mean": mean(values), "median": median(values), "ci95": [low, high],
            "inconclusive": low <= 0 <= high, "pairs": differences}


def controller_summary(rows):
    result = {}
    for scenario in SCENARIOS:
        table = {(r["seed"], r["policy"]): r for r in rows if r["scenario"] == scenario}
        seeds = sorted({seed for seed, _ in table})
        matched = [s for s in seeds if table[s, "ddpg"]["fallbackCount"] == 0]
        samples = {"initial": [s for s in matched if s in SEEDS]}
        if set(seeds) & set(EXTENSION):
            samples["extended"] = matched
        entry = {"seeds": len(seeds), "excludedForFallback": sorted(set(seeds) - set(matched)), "samples": {}}
        for label, chosen in samples.items():
            means = {}
            for policy in POLICIES:
                episodes = [table[s, policy] for s in chosen]
                if not episodes:
                    continue
                means[policy] = {key: mean(e[key] for e in episodes) for key in
                                 (PRIMARY, "spillAfterMarketKwh", "totalReward", "meanFeeBps", "fillsExecuted")}
                means[policy]["physicalUnservedKwh"] = mean(
                    sum(t["physicalUnservedKwh"] for t in e["trace"]) for e in episodes)
                means[policy]["grossImbalanceKw"] = mean(
                    abs(t["generationKW"] - t["loadKW"]) for e in episodes for t in e["trace"])
                means[policy]["reserveMismatches"] = sum(
                    t["actualK"] != t["expectedK"] for e in episodes for t in e["trace"])
            entry["samples"][label] = {"means": means, "unmetDifference": {
                c: paired([(s, table[s, c][PRIMARY] - table[s, "fixed_134bps"][PRIMARY]) for s in chosen])
                for c in CANDIDATES}}
        result[scenario] = entry
    return result


def security_summary(cases):
    seeds = sorted({c["seed"] for c in cases})
    disputed = [c for c in cases if c["invalidAtIncident"]]
    per_seed = [(s, mean(c["enforcement"]["incorrectWh"] - c["observation"]["incorrectWh"]
                         for c in disputed if c["seed"] == s)) for s in seeds]
    scenarios = {}
    for name in dict.fromkeys(c["scenario"] for c in cases):
        chosen = [c for c in cases if c["scenario"] == name]
        scenarios[name] = {
            "group": chosen[0]["group"], "cases": len(chosen), "disputed": chosen[0]["invalidAtIncident"],
            "states": {m: sorted({c[m]["state"] for c in chosen}) for m in MODES},
            **{m: {key: sum(c[m][key] for c in chosen) for key in COSTS} for m in MODES},
        }
    return {
        "cases": len(cases), "disputedCases": len(disputed),
        "incorrectWhPerDisputedCase": {m: mean(c[m]["incorrectWh"] for c in disputed) for m in MODES},
        "difference": paired(per_seed),
        "totals": {m: {key: sum(c[m][key] for c in cases) for key in COSTS} for m in MODES},
        "scenarios": scenarios,
    }


def load_summary(path):
    tiers, last_step, reconnected = {}, {}, set()
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            record = json.loads(line)
            name = record.get("tier")
            if name is None:
                continue
            tier = tiers.setdefault(name, defaultdict(list))
            if "count" in record:
                tier["viewers"] = record["count"]
                tier["start"] = record["start"]
                last_step.clear()
            elif "sample" in record:
                tier["samples"].append(record["sample"])
            elif "rows" in record:
                tier["pending"].append(record["pending"])
                if "queues" in record:
                    tier["queued"].append(record["queues"]["queuedPackets"])
                    tier["perViewer"].append(record["queues"]["maxPerViewer"])
                if record.get("replay"):
                    tier["replay"].append(record["replay"])
                for row in record["rows"]:
                    viewer = row[0]
                    if isinstance(row[1], str):
                        tier["events"].append(row[1])
                        if row[1] == "connect":
                            reconnected.add(viewer)
                        continue
                    step, latency = row[1], row[3]
                    tier["latency"].append(latency)
                    if row[4] is not None:
                        tier["render"].append(row[4])
                    tier["buffer"].append(row[5])
                    previous = last_step.get(viewer)
                    if previous is not None:
                        if step == previous:
                            tier["duplicates"].append(step)
                        elif step > previous + 1:
                            key = "reconnectGap" if viewer in reconnected else "dropped"
                            tier[key].append(step - previous - 1)
                    last_step[viewer] = step
                    reconnected.discard(viewer)
            elif "end" in record:
                tier["end"] = record
    result = {}
    for name, tier in tiers.items():
        if "end" not in tier:
            result[name] = {"complete": False}
            continue
        end, samples = tier["end"], tier["samples"]
        seconds = (end["end"] - tier["start"]) / 1000
        stats = end["stats"]
        entry = {
            "complete": True, "viewers": tier["viewers"], "seconds": round(seconds), "ticks": len(tier["latency"]),
            "latencyMs": {"p50": float(np.percentile(tier["latency"], 50)),
                          "p95": float(np.percentile(tier["latency"], 95)), "max": max(tier["latency"])},
            "renderMsP95": float(np.percentile(tier["render"], 95)) if tier["render"] else None,
            "droppedSteps": sum(tier["dropped"]), "stepsMissedAcrossReconnect": sum(tier["reconnectGap"]),
            "duplicateTicks": len(tier["duplicates"]),
            "connects": tier["events"].count("connect"), "connectErrors": tier["events"].count("connect_error"),
            "maxClientWriteBuffer": max(tier["buffer"]), "maxPendingIntents": max(tier["pending"]),
            "missingFromEngine": end.get("missing"), "comparedFills": end.get("compared"),
            "duplicateFills": int(stats["fills"]) - min(int(stats["commands"]), int(stats["deliveries"])),
            "inconsistentFills": end["inconsistent"], "fills": int(stats["fills"]),
            "candles": end["candles"], "candleClockLagMs": end["clock"] - end["latest"],
        }
        if tier["queued"]:
            entry["maxServerQueuedPackets"] = max(tier["queued"])
            entry["maxServerQueuePerViewer"] = max(tier["perViewer"])
        rendered = [r for r in tier["replay"] if "rendered" in r]
        if rendered:
            entry["chartSamples"] = len(rendered)
            entry["lastRenderedStep"] = rendered[-1]["step"]
            entry["fullWindows"] = sum(r["rendered"]["count"] == 500 for r in rendered)
            entry["windowMismatches"] = sum(r["rendered"]["last"] != r["last"] or
                                            r["rendered"]["count"] != r["buckets"] for r in rendered)
        if samples:
            entry["minAvailableMiB"] = round(min(s["available"] for s in samples) / 1024 ** 2)
            entry["services"] = {
                service: {"peakRssMiB": round(max(s[service][0] for s in samples) / 1024 ** 2),
                          "meanCpuPercentOfOneCore": round(100 * sum(s[service][1] for s in samples[1:])
                                                           / max((samples[-1]["time"] - samples[0]["time"]) / 1000, 1), 1)}
                for service in ("engine", "gateway", "browser", "postgres")}
        result[name] = entry
    return result


def replay_trace(rows):
    chosen = {r["policy"]: r["trace"] for r in rows if r["scenario"] == "combined" and r["seed"] == SEEDS[0]}
    return {"scenario": "combined", "seed": SEEDS[0], "steps": [
        {"step": i + 1, "generationKW": t["generationKW"], "loadKW": t["loadKW"],
         "policies": {p: {"feeBps": chosen[p][i]["selectedFeeBps"], "unmetKwh": chosen[p][i]["unmetAfterMarketKwh"],
                          "energyWh": chosen[p][i]["energyWh"], "stableMinor": chosen[p][i]["stableMinor"],
                          "actualK": chosen[p][i]["actualK"], "expectedK": chosen[p][i]["expectedK"]}
                      for p in POLICIES}}
        for i, t in enumerate(chosen["fixed_134bps"])]}


def markdown(summary):
    lines = ["# Phase 14 results (synthetic pilot v2)", "",
             "Rebuilt by `python experiments/report.py` with `enforce_deadline=False` for deterministic CPU/GPU replay.",
             "Differences are candidate minus baseline; negative favors the candidate.",
             "A 95% interval that spans zero is inconclusive. Load and chain timing logs carry over from `v1`.",
             "", "## Controllers: unmet kWh per simulated day against fixed 134 bps", "",
             "| Environment | Sample | Candidate | n | Mean | Median | 95% interval | Verdict |",
             "|---|---|---|---|---|---|---|---|"]
    for scenario, entry in summary["controllers"].items():
        for label, sample in entry["samples"].items():
            for candidate, d in sample["unmetDifference"].items():
                if not d["n"]:
                    lines.append(f"| {scenario} | {label} | {candidate} | 0 | — | — | — | No matched days |")
                    continue
                verdict = "Inconclusive" if d["inconclusive"] else ("Lower" if d["mean"] < 0 else "Higher")
                lines.append(f"| {scenario} | {label} | {candidate} | {d['n']} | {d['mean']:.4f} | "
                             f"{d['median']:.4f} | {d['ci95'][0]:.4f} to {d['ci95'][1]:.4f} | {verdict} |")
        if entry["excludedForFallback"]:
            lines.append(f"\nExcluded for actor fallback in {scenario}: {entry['excludedForFallback']}\n")
    security = summary["security"]
    d = security["difference"]
    rates = security["incorrectWhPerDisputedCase"]
    lines += ["", "## Security: monitoring against enforcement", "",
              f"{security['cases']} cases, {security['disputedCases']} disputed. Incorrectly settled Wh per "
              f"disputed case: {rates['observation']:g} observed, {rates['enforcement']:g} enforced. "
              f"Paired difference {d['mean']:g} Wh, 95% interval {d['ci95'][0]:g} to {d['ci95'][1]:g}.",
              "These are deterministic fixtures, so the interval reflects fixture design, not field variation.",
              "Admission is offline and fixture level, not the live gateway and database.", "",
              "| Cost | Monitoring | Enforcement |", "|---|---|---|"]
    lines += [f"| {key} | {security['totals']['observation'][key]} | {security['totals']['enforcement'][key]} |"
              for key in COSTS]
    lines += ["", "## Local load", "",
              "One Chromium page holding one authenticated Socket.IO connection per viewer. This measures the feed",
              "and light rendering, not full dashboards, and says nothing about public capacity.", "",
              "| Stage | Viewers | Seconds | p50 ms | p95 ms | Dropped | Across reconnect | Duplicate fills | "
              "Inconsistent fills | Min free MiB |", "|---|---|---|---|---|---|---|---|---|---|"]
    for name, t in summary["load"].items():
        if not t["complete"]:
            lines.append(f"| {name} | | | | incomplete | | | | | |")
            continue
        lines.append(f"| {name} | {t['viewers']} | {t['seconds']} | {t['latencyMs']['p50']:g} | "
                     f"{t['latencyMs']['p95']:g} | {t['droppedSteps']} | {t['stepsMissedAcrossReconnect']} | "
                     f"{t['duplicateFills']} | {t['inconsistentFills']} | {t.get('minAvailableMiB', '—')} |")
    again = (summary.get("loadRecheck") or {}).get("endurance")
    if again and again["complete"]:
        lines += ["", "The first endurance check read the engine's fills before the database rows, so fills committed",
                  "in between counted as inconsistent. The stage was repeated with the order reversed:",
                  f"{again['comparedFills']} stored fills compared, {again['inconsistentFills']} inconsistent, "
                  f"{again['missingFromEngine']} missing from the engine, {again['duplicateFills']} duplicated."]
    lines += ["", "## Proof and chain timing", ""]
    if summary["chain"]:
        lines += [f"{summary['chain']['chain']}.", "", "| Run | Prove ms | Verify ms | Receipt ms | Gas | Failed |",
                  "|---|---|---|---|---|---|"]
        lines += [f"| {r['repetition']} | {r.get('proveMs', '—')} | {r.get('verifyMs', '—')} | "
                  f"{r.get('receiptMs', '—')} | {r.get('gasUsed', '—')} | {r['failed']} |"
                  for r in summary["chain"]["repetitions"]]
    else:
        lines.append("Missing: chain.json has not been produced.")
    return "\n".join(lines) + "\n"


def build():
    rows = read_rows(OUT / "controller.ndjson.gz")
    fallback = OUT.parent / "v1"
    def asset(name):
        path = OUT / name
        return path if path.exists() else fallback / name
    chain = asset("chain.json")
    load_log = asset("load.ndjson")
    load_recheck = asset("load-recheck.ndjson")
    train_log = OUT / "sandbox/train.csv"
    with train_log.open(encoding="utf-8") as handle:
        training = [{"episode": int(r["episode"]), "totalReward": float(r["total_reward"])}
                    for r in csv.DictReader(handle)]
    return {
        "version": 2,
        "controllers": controller_summary(rows),
        "security": security_summary(read_rows(OUT / "security.ndjson.gz")),
        "load": load_summary(load_log),
        # Repeat of the endurance stage after the consistency check was corrected.
        "loadRecheck": load_summary(load_recheck) if load_recheck.exists() else None,
        "chain": json.loads(chain.read_text(encoding="utf-8")) if chain.exists() else None,
        "training": training,
        "replay": replay_trace(rows),
    }


if __name__ == "__main__":
    summary = build()
    (OUT / "summary.json").write_text(json.dumps(summary, allow_nan=False, indent=1) + "\n", encoding="utf-8")
    (OUT / "results.md").write_text(markdown(summary), encoding="utf-8")
    print(markdown(summary))
