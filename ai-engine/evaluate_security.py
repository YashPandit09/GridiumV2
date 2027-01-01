"""Generate the fixed offline lab report consumed by the protected browser."""
import json
import subprocess
from detection import decisions, fit, FEATURE_VERSION
from lab import replay, ROOT, MANIFEST


def features(seeds):
    return [row["observation"]["features"] for seed in seeds for row in replay("normal", seed)]


def paired_cases(seeds):
    """The same fixture evidence enters both modes. Labels are joined after disposition."""
    from scenarios import build_day_scenario
    from market import SimulatedMarket
    from dispatch import default_household_accounts
    from hashlib import sha256

    index = MANIFEST["interval"]
    cases = []
    for seed in seeds:
        for name, change in MANIFEST["scenarios"].items():
            rows = replay(name, seed)
            prediction = decisions(rows, None)
            events = {index: [change["weather"]], index+1: ["reset"]} if "weather" in change else {}
            day = build_day_scenario(seed, events=events)["intervals"]
            def total(key):
                return sum(t["truth"][key] for t in day)
            cases.append(dict(seed=seed, scenario=name, event=prediction[index], following=prediction[index+1]["reasons"],
                              observed=rows[index]["observation"], servedKwh=total("served_load_kwh"),
                              unmetKwh=total("unserved_kwh"), inputDigest=sha256(json.dumps(rows, sort_keys=True).encode()).hexdigest()))
    script = ROOT / "experiments/admission.cjs"
    outcomes = json.loads(subprocess.check_output(["node", str(script)], input=json.dumps(cases), text=True))
    if len(outcomes) != len(cases):
        raise RuntimeError("Incomplete security replay")
    for case, responses in zip(cases, outcomes):
        name = case["scenario"]
        invalid = name in {"disputed", "oracle", "duplicate", "stale", "unknown", "unauthorized", "proof", "delivery"}
        case["invalidAtIncident"] = invalid
        case["group"] = ("fault" if name in {"battery", "delivery", "outage"} else
                         "suspicious" if invalid or name == "volume" else "ordinary")
        for mode, response in responses.items():
            key = case["event"]["id"]
            if response["id"] != key or not response["authenticated"]:
                raise ValueError("Missing authenticated decision")
            disposition = response["state"]
            delayed = disposition in ("held", "pending reconciliation")
            post = disposition == "eligible" or (response["release"] == "released" and not invalid)
            pool = SimulatedMarket(initial_accounts=default_household_accounts(16))
            if post:
                for _ in range(2):
                    result = pool.execute_swap(command_id=key, expected_run_id=pool.run_id, side="energy_to_stable",
                                               amount_in=100, min_amount_out=1, fee_bps=134,
                                               current_step=index+1+int(delayed), step=index+1+int(delayed), node_id=0)
                    if result["status"] != "filled" or len(pool.fills) != 1:
                        raise ValueError("Settlement did not reconcile")
            case[mode] = dict(response, incorrectWh=100*int(invalid and disposition=="eligible"),
                              validDelayed=int(not invalid and delayed), validDenied=int(not invalid and disposition=="denied"),
                              falseHolds=int(not invalid and disposition=="held"), escrowWh=100*int(delayed),
                              postedWh=100*len(pool.fills), energyWh=pool.energy_wh, stableMinor=pool.stable_minor)
    return cases


def study():
    try:
        model = fit(features(range(101, 113)), features(range(201, 207)))
    except (ImportError, ValueError, RuntimeError):
        model = None
    runs = {}
    seed = MANIFEST["seed"]
    for name in MANIFEST["scenarios"]:
        rows = replay(name, seed)
        predictions = decisions(rows, model)
        assert predictions == decisions(replay(name, seed), model)
        assert all(p["score"] is None for p in decisions(rows,None))
        runs[name] = rows, predictions
    labels = json.loads((ROOT / "fixtures/labels.json").read_text())
    assert set(labels["positive"]+labels["negative"]) == set(runs)
    matrix = {mode:dict.fromkeys(["tp","fp","tn","fn"],0) for mode in ("rules","combined")}
    report = []
    policy = ROOT / "backend/security/response.js"
    for name,(rows,predictions) in runs.items():
        states = json.loads(subprocess.check_output(["node",str(policy)], text=True,
                            input=json.dumps([p["reasons"] for p in predictions])))
        false_positives = []
        holds = []
        misses = []
        for i,(p,(_,state,recovery)) in enumerate(zip(predictions,states)):
            positive = name in labels["positive"] and i == labels["interval"]
            for mode in matrix:
                alert = bool(p["reasons"]) or (mode=="combined" and p["advisory"])
                matrix[mode][("t" if alert==positive else "f")+("p" if alert else "n")] += 1
                if mode=="combined" and alert and not positive:
                    false_positives.append(p["id"])
                if mode=="combined" and positive and not alert:
                    misses.append(p["id"])
            if state=="held":
                assert recovery=="released"
                holds.append(i)
        index = MANIFEST["interval"]
        p = predictions[index]
        # Each affected settlement fixture represents one 100 Wh transfer.
        # Admission and escrow are identical in both modes. Post a delivery once.
        settlements = {}
        for mode,state in zip(("observation","enforcement"),states[index][:2]):
            ledger = {}
            has_order = name in ("disputed","oracle","battery","delivery","proof","withdrawal","volume")
            if has_order and state != "denied":
                for _ in range(2):
                    if state == "eligible" or state == "pending reconciliation" or states[index][2]=="released":
                        ledger.setdefault(p["id"],100)
            delayed = has_order and state in ("held","pending reconciliation")
            settlements[mode] = dict(postedWh=sum(ledger.values()),initialDeliveredWh=0 if delayed else sum(ledger.values()),
                                     pendingWhAtIncident=100 if delayed else 0,finalEscrowWh=0)
        report.append(dict(scenario=name,runId=f"{name}-{seed}",node=MANIFEST["node"],settlements=settlements,
            label=name in labels["positive"],event=p,observation=states[index][0],enforced=states[index][1],recovery=states[index][2],
            physicalLoadKWh=sum(r["loadKWh"] for r in rows),falsePositives=false_positives,misses=misses,
            detectedAfterMinutes=0 if name in labels["positive"] and not misses else None,
            caseCount=len(holds),heldOrders=[predictions[i]["id"] for i in holds],
            holdMinutes=30*len(holds),unnecessaryHoldMinutes=sum(30 for i in holds if
            name not in labels["positive"] or i!=index)))
    cloud, disputed = [next(r for r in report if r["scenario"]==k) for k in ("cloud","disputed")]
    assert cloud["physicalLoadKWh"]==disputed["physicalLoadKWh"]
    assert "capacity" not in cloud["event"]["reasons"] and disputed["heldOrders"]==[disputed["event"]["id"]]
    return dict(featureVersion=FEATURE_VERSION,threshold=model[1] if model else None,
                seed=seed,matrix=matrix,runs=report)


if __name__ == "__main__":
    output = ROOT / "fixtures/security-replay.json"
    output.write_text(json.dumps(study(),indent=2)+"\n",encoding="utf-8")
