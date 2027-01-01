"""Generate the fixed offline lab report consumed by the protected browser."""
import json
import subprocess
from detection import decisions, fit, FEATURE_VERSION
from lab import replay, ROOT, MANIFEST


def features(seeds):
    return [row["observation"]["features"] for seed in seeds for row in replay("normal", seed)]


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
