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


def _simulate_settlement(name, seed, index, mode, state, recovery_status, order):
    """Run one order through SimulatedMarket with explicit escrow and delivery reconciliation."""
    from dispatch import default_household_accounts
    from market import SimulatedMarket

    pool = SimulatedMarket(run_id=f"{name}-{seed}-{mode}", initial_accounts=default_household_accounts(16))
    quote = pool.create_quote(order["side"], order["amountIn"], order["feeBps"], step=order["step"],
                              min_amount_out=order["minAmountOut"])
    locked_escrow = order["amountIn"] if state in ("held", "pending reconciliation") else 0
    delivered = state == "eligible" or (state == "held" and recovery_status == "released")
    fill = None
    if delivered:
        # Execute twice to prove idempotent settlement with exactly one fill.
        for _ in range(2):
            result = pool.execute_swap(
                command_id=f"{name}-{seed}-{index}",
                expected_run_id=pool.run_id,
                side=order["side"],
                amount_in=order["amountIn"],
                min_amount_out=order["minAmountOut"],
                fee_bps=order["feeBps"],
                current_step=order["step"] + int(state == "held"),
                step=order["step"],
                node_id=order["nodeId"],
                quote_id=quote["quoteId"],
            )
            if result["status"] != "filled" or len(pool.fills) != 1:
                raise RuntimeError(f"Settlement failed to reconcile for {name}/{seed}/{mode}")
            fill = result
    conserved = pool.available() and pool.asset_totals() == pool.initial_totals and pool.k >= pool.initial_k
    pending_delivery = state == "pending reconciliation"
    unresolved_hold = state == "held" and recovery_status != "released"
    reconciled = conserved and not pending_delivery and not unresolved_hold
    final_escrow = 0 if reconciled else locked_escrow
    posted_wh = fill["amountIn"] if fill else 0
    return dict(
        postedWh=posted_wh,
        initialDeliveredWh=0 if state in ("held", "pending reconciliation") else posted_wh,
        deliveredWh=posted_wh if delivered else 0,
        pendingWhAtIncident=locked_escrow,
        finalEscrowWh=final_escrow,
        amountOutMinor=fill["amountOut"] if fill else 0,
        feeWh=fill["feeAmount"] if fill else 0,
        energyReserveWh=pool.energy_wh,
        stableReserveMinor=pool.stable_minor,
        fillCount=len(pool.fills),
        reconciled=reconciled,
        conserved=conserved,
        escrowState=("released" if final_escrow == 0 and locked_escrow else
                     "none" if locked_escrow == 0 else "locked"),
    )


def _recovery_gate_checks():
    """Verify non-operator, stale, and unreconciled recovery attempts are rejected."""
    policy = ROOT / "backend/security/response.js"
    script = (
        "const {recoveryDecision}=require(process.argv[1]);"
        "process.stdout.write(JSON.stringify({"
        "nonOperator:recoveryDecision(true,true,true,'analyst'),"
        "staleFollowup:recoveryDecision(true,false,true,'operator'),"
        "unreconciled:recoveryDecision(true,true,false,'operator'),"
        "authorized:recoveryDecision(true,true,true,'operator')"
        "}))"
    )
    checks = json.loads(subprocess.check_output(["node", "-e", script, str(policy)], text=True))
    assert checks == {
        "nonOperator": "review required",
        "staleFollowup": "review required",
        "unreconciled": "review required",
        "authorized": "released",
    }
    return checks


def _evaluate_seed(seed, model, labels):
    """Evaluate all scenarios for one held-out source day with matched orders."""
    policy = ROOT / "backend/security/response.js"
    index = MANIFEST["interval"]
    runs = {}
    for name in MANIFEST["scenarios"]:
        rows = replay(name, seed)
        predictions = decisions(rows, model)
        assert predictions == decisions(replay(name, seed), model)
        assert all(p["score"] is None for p in decisions(rows, None))
        runs[name] = rows, predictions
    matrix = {mode: dict.fromkeys(["tp", "fp", "tn", "fn"], 0) for mode in ("rules", "combined")}
    report = []
    order = dict(side="energy_to_stable", amountIn=100, minAmountOut=1,
                 feeBps=134, nodeId=MANIFEST["node"], step=index + 1)
    for name, (rows, predictions) in runs.items():
        states = json.loads(subprocess.check_output(["node", str(policy)], text=True,
                            input=json.dumps([p["reasons"] for p in predictions])))
        false_positives = []
        holds = []
        misses = []
        for i, (p, (_, state, recovery)) in enumerate(zip(predictions, states)):
            positive = name in labels["positive"] and i == labels["interval"]
            for mode in matrix:
                alert = bool(p["reasons"]) or (mode == "combined" and p["advisory"])
                matrix[mode][("t" if alert == positive else "f") + ("p" if alert else "n")] += 1
                if mode == "combined" and alert and not positive:
                    false_positives.append(p["id"])
                if mode == "combined" and positive and not alert:
                    misses.append(p["id"])
            if state == "held":
                if recovery == "released":
                    holds.append(i)
        p = predictions[index]
        obs_state, enf_state, raw_recovery = states[index]
        # Disputed/fault holds require an operator + fresh clean reading + confirmed delivery.
        following = predictions[index + 1]["reasons"]
        next_clean = len(following) == 0 and "delivered" not in p["reasons"] and "available" not in p["reasons"]
        recovery = (raw_recovery if (enf_state == "held" and next_clean) else
                    "review required" if enf_state in ("held", "pending reconciliation") else None)
        recovery_mode = ("simulated_operator_approval" if recovery == "released" else
                         "manual_review_required" if recovery == "review required" else "not_applicable")
        settlements = {
            "observation": _simulate_settlement(name, seed, index, "observation", obs_state, None, order),
            "enforcement": _simulate_settlement(name, seed, index, "enforcement", enf_state, recovery, order),
        }
        report.append(dict(
            scenario=name, runId=f"{name}-{seed}", seed=seed, node=MANIFEST["node"], order=order,
            settlements=settlements, label=name in labels["positive"], event=p,
            observation=obs_state, enforced=enf_state, recovery=recovery, recoveryMode=recovery_mode,
            physicalLoadKWh=sum(r["loadKWh"] for r in rows), falsePositives=false_positives, misses=misses,
            detectedAfterMinutes=0 if name in labels["positive"] and not misses else None,
            caseCount=len(holds) + int(enf_state == "held" and recovery != "released"),
            heldOrders=[predictions[i]["id"] for i in holds] + ([p["id"]] if enf_state == "held" and index not in holds else []),
            holdMinutes=30 * (len(holds) + int(enf_state == "held" and index not in holds)),
            unnecessaryHoldMinutes=sum(30 for i in holds if name not in labels["positive"] or i != index),
        ))
    cloud, disputed = [next(r for r in report if r["scenario"] == k) for k in ("cloud", "disputed")]
    assert cloud["order"] == disputed["order"]
    assert cloud["physicalLoadKWh"] == disputed["physicalLoadKWh"]
    assert "capacity" not in cloud["event"]["reasons"] and disputed["heldOrders"] == [disputed["event"]["id"]]
    delivery = next(r for r in report if r["scenario"] == "delivery")
    assert delivery["settlements"]["enforcement"]["deliveredWh"] == 0
    assert delivery["settlements"]["enforcement"]["finalEscrowWh"] == order["amountIn"]
    return matrix, report


def study(held_out_seeds=None):
    training_seeds = list(range(101, 113))
    validation_seeds = list(range(201, 207))
    seed = MANIFEST["seed"]
    seeds = list(held_out_seeds) if held_out_seeds is not None else [seed, 301, 302, 303, 304, 305, 306, 307, 308, 309]
    assert not (set(seeds) & (set(training_seeds) | set(validation_seeds)))
    try:
        model = fit(features(training_seeds), features(validation_seeds))
    except (ImportError, ValueError, RuntimeError):
        model = None
    labels = json.loads((ROOT / "fixtures/labels.json").read_text())
    assert set(labels["positive"] + labels["negative"]) == set(MANIFEST["scenarios"])
    gate_checks = _recovery_gate_checks()
    aggregate = {mode: dict.fromkeys(["tp", "fp", "tn", "fn"], 0) for mode in ("rules", "combined")}
    per_seed = []
    primary_matrix = primary_report = None
    matched_pairs = []
    for day_seed in seeds:
        day_matrix, day_report = _evaluate_seed(day_seed, model, labels)
        for mode in aggregate:
            for key in aggregate[mode]:
                aggregate[mode][key] += day_matrix[mode][key]
        cloud, disputed, delivery = [next(r for r in day_report if r["scenario"] == k) for k in ("cloud", "disputed", "delivery")]
        matched_pairs.append(dict(
            seed=day_seed,
            orderMatched=cloud["order"] == disputed["order"],
            loadMatched=cloud["physicalLoadKWh"] == disputed["physicalLoadKWh"],
            cloudEnforcedPostedWh=cloud["settlements"]["enforcement"]["postedWh"],
            disputedObservedPostedWh=disputed["settlements"]["observation"]["postedWh"],
            disputedEnforcedPostedWh=disputed["settlements"]["enforcement"]["postedWh"],
            deliveryEnforcedPostedWh=delivery["settlements"]["enforcement"]["postedWh"],
            deliveryFinalEscrowWh=delivery["settlements"]["enforcement"]["finalEscrowWh"],
        ))
        per_seed.append(dict(seed=day_seed, matrix=day_matrix))
        if day_seed == seed:
            primary_matrix, primary_report = day_matrix, day_report
    if primary_report is None:
        primary_matrix, primary_report = _evaluate_seed(seeds[0], model, labels)
    return dict(
        featureVersion=FEATURE_VERSION,
        threshold=model[1] if model else None,
        seed=seed,
        trainingSeeds=training_seeds,
        validationSeeds=validation_seeds,
        heldOutSeeds=seeds,
        matrix=primary_matrix,
        recoveryGateChecks=gate_checks,
        multiDay=dict(
            dayCount=len(seeds),
            aggregateMatrix=aggregate,
            perSeed=per_seed,
            matchedPairs=matched_pairs,
        ),
        runs=primary_report,
    )


if __name__ == "__main__":
    output = ROOT / "fixtures/security-replay.json"
    output.write_text(json.dumps(study(),indent=2)+"\n",encoding="utf-8")
