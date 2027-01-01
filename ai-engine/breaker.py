"""Single-writer trading policy. State is included in the market checkpoint."""


def initial():
    return dict(state="normal", nodeId=None, history=[], window=None)


def blocked(policy, node=None):
    return policy["state"] != "normal" and policy["nodeId"] in (None, node)


def transition(policy, state, step, actor, reason, node=None):
    if state == policy["state"]:
        return False
    policy["history"].append(dict(previous=policy["state"], state=state, step=step,
                                  actor=actor, reason=reason, nodeId=node, window=policy["window"]))
    policy.update(state=state, nodeId=node, window=None)
    return True


def observe(policy, fill, energy, stable):
    step = fill["step"]
    window = policy["window"]
    if not window or window["step"] != step:
        window = policy["window"] = dict(step=step, energy=energy, stable=stable, orders=[], volumeWh=0)
    window["orders"].append(fill["commandId"])
    window["volumeWh"] += fill["amountIn"] if fill["side"] == "energy_to_stable" else fill["amountOut"]
    window.update(endEnergy=fill["newEnergyReserveWh"], endStable=fill["newStableReserveMinor"])
    if (window["volumeWh"] >= 1000 and
            window["endStable"] * window["energy"] * 100 <= window["stable"] * window["endEnergy"] * 90):
        return transition(policy, "paused", step, "engine", "Reserve price declined at least 10%")
    return False


def decide(sim, action, body, actor, fresh):
    market = sim.env.market
    policy = market.policy
    state = policy["state"]
    reason = body.get("reason")
    node = body.get("nodeId")
    if not actor.startswith("operator:") or not isinstance(reason, str) or not 3 <= len(reason.strip()) <= 200:
        raise ValueError("Operator and reason required")
    if body.get("runId") != sim.run or body.get("version") != len(policy["history"]):
        raise ValueError("Refresh market state")
    if action == "pause" and state != "paused":
        target, node = "paused", None
    elif action == "restrict" and state == "normal" and type(node) is int and node in market.accounts:
        target = "restricted"
    elif action in ("recover", "resume"):
        if not fresh or not market.available() or market.pending:
            raise ValueError("Reconciliation or fresh data required")
        if action == "recover" and state in ("restricted", "paused"):
            target, node = "recovering", policy["nodeId"]
        elif action == "resume" and state == "recovering":
            target, node = "normal", None
        else:
            raise ValueError("Review required")
    else:
        raise ValueError("Invalid transition")
    transition(policy, target, sim.step, actor, reason.strip(), node)
    sim.env.market_paused = blocked(policy)
    if blocked(policy) or target == "normal":
        market.quotes.clear()
    return policy["history"][-1]
