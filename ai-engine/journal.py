"""Local, single-writer recovery log. PostgreSQL remains the query and audit store."""
import json
import sqlite3
from collections import OrderedDict
from datetime import datetime, timezone
from itertools import islice
from pathlib import Path

import numpy as np


def encode(value):
    def convert(item):
        if isinstance(item, (set, np.ndarray)):
            return list(item)
        if isinstance(item, np.generic):
            return item.item()
        if isinstance(item, np.random.Generator):
            return item.bit_generator.state
        raise TypeError(type(item).__name__)

    return json.dumps(value, default=convert, allow_nan=False, separators=(",", ":"))


def checkpoint(sim):
    env = sim.env
    return encode(dict(
        version=1, run=sim.run, seed=sim.seed, step=sim.step, record=sim.record, commands=sim.commands,
        status=sim.status, fee=sim.last_fee_bps, obs=sim.obs, served=sim.served_kwh,
        env={k: getattr(env, k) for k in ("_amm_x", "_amm_y", "_prev_price", "_step_count", "_market_step", "market_paused")},
        physics={k: v for k, v in vars(env.physics).items() if k != "last_truth"},
        monitor=dict(samples=sim.monitor.samples, previous=sim.monitor.previous),
        market={k: v for k, v in vars(env.market).items() if k not in ("orders", "fills", "deliveries", "postings")},
    ))


def restore(sim, data):
    if data["version"] != 1 or data["run"] != data["market"]["run_id"]:
        raise ValueError("Incompatible checkpoint")
    sim.run, sim.step, sim.record = data["run"], data["step"], data["record"]
    sim.seed = data.get("seed", int(sim.run[:8], 16) % (2**31))
    sim.status, sim.last_fee_bps = data["status"], data["fee"]
    sim.served_kwh = data.get("served")
    sim.commands = OrderedDict(data["commands"])
    sim.monitor.samples = data["monitor"]["samples"]
    sim.monitor.previous = set(data["monitor"]["previous"])
    env = sim.env
    sim.obs = env._current_state = np.array(data["obs"], dtype=np.float32)
    for target, values in [(env, data["env"]), (env.physics, data["physics"]), (env.market, data["market"])]:
        for key, value in values.items():
            if key.endswith("_rng"):
                getattr(target, key).bit_generator.state = value
                continue
            if key in ("reported_override", "accounts", "collateral", "lp_shares"):
                value = {int(k): v for k, v in value.items()}
            elif key in ("pending", "_slashed_nodes"):
                value = set(value)
            elif key == "initial_totals":
                value = tuple(value)
            elif key == "quotes":
                value = OrderedDict(value)
            if key not in vars(target):
                raise ValueError("Incompatible checkpoint field")
            setattr(target, key, value)
    if env.market_paused and env.market.policy["state"] == "normal":
        import breaker
        breaker.transition(env.market.policy, "paused", sim.step, "engine", "Restored legacy pause")
    if not env.market.available():
        raise ValueError("Unbalanced recovery checkpoint")


class Journal:
    def __init__(self, filename, sim):
        Path(filename).parent.mkdir(parents=True, exist_ok=True)
        db = self.db = sqlite3.connect(filename, timeout=1)
        db.executescript("""
            PRAGMA locking_mode=EXCLUSIVE;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS head(id INTEGER PRIMARY KEY CHECK(id=1), seq INTEGER, state TEXT);
            CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY, body TEXT NOT NULL);
            BEGIN EXCLUSIVE;
        """)
        self.failed = False
        self.seq = self.orders = self.fills = self.postings = 0
        row = db.execute("SELECT seq, state FROM head").fetchone()
        if row:
            restore(sim, json.loads(row[1]))
            market = sim.env.market
            for seq, body in db.execute("SELECT seq, body FROM receipts ORDER BY seq"):
                receipt = json.loads(body)
                if seq != self.seq + 1 or receipt["runId"] != sim.run:
                    raise ValueError("Missing or unrelated engine receipt")
                self.seq = seq
                for order in receipt["orders"]:
                    market.orders[order["commandId"]] = order
                    if order["status"] == "filled":
                        market.fills.append(order)
                market.deliveries.extend(receipt["deliveries"])
                market.postings.extend(receipt.get("postings", []))
            self.orders, self.fills, self.postings = len(market.orders), len(market.fills), len(market.postings)
            if self.seq != row[0] or self.fills != len(market.deliveries):
                raise ValueError("Incomplete engine journal")
        db.commit()

    def save(self, sim, *, tick=False, actor="engine", request=None, command=None):
        market = sim.env.market
        if self.failed:
            raise RuntimeError("Journal unavailable")
        self.failed = True
        count = len(market.orders) - self.orders
        orders = list(islice(reversed(market.orders.values()), count))[::-1]
        history = market.policy["history"]
        if not command and history and history[-1]["actor"] == "engine" and history[-1]["window"]:
            decision = history[-1]
            trigger = decision["window"]["orders"][-1]
            if any(o["commandId"] == trigger for o in orders):
                command = dict(status="recorded", event="market_pause", commandId=f"breaker-{len(history)}",
                               runId=sim.run, effectiveStep=decision["step"], decision=decision)
        observed = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        receipt = dict(observedAt=observed, runId=sim.run, actor=actor, orders=orders, request=request, command=command,
                       deliveries=market.deliveries[self.fills:], postings=market.postings[self.postings:],
                       tick=json.loads(sim.record) if tick else None)
        with self.db:
            self.db.execute("INSERT INTO receipts VALUES (?,?)", (self.seq + 1, encode(receipt)))
            self.db.execute("INSERT OR REPLACE INTO head VALUES (1,?,?)", (self.seq + 1, checkpoint(sim)))
        self.seq += 1
        self.orders, self.fills, self.postings = len(market.orders), len(market.fills), len(market.postings)
        self.failed = False

    def page(self, after):
        rows = self.db.execute("SELECT seq,body FROM receipts WHERE seq>? ORDER BY seq LIMIT 24", (after,))
        return [dict(json.loads(body), seq=seq) for seq, body in rows]
