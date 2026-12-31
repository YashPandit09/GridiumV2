"""Gridium single-writer simulation service. Run one worker per lab."""
import asyncio
import json
import os
from collections import OrderedDict
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import numpy as np
import torch
import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError

from aegis_env import AegisEnv, MAX_STEPS
from ddpg_agent import DDPGAgent, DEVICE

TICK_INTERVAL = 0.5
TRAIN_EVERY = 20
# reset() observes hour 0.0 without consuming an interval; step 1 covers 00:00 UTC.
SIM_START = datetime(2000, 1, 1, 0, 0, tzinfo=timezone.utc)
agent = DDPGAgent()


def _try_load_pretrained_actor() -> bool:
    """
    Attempts to load pre-trained Actor weights into the DDPG agent.

    This function searches for 'aegis_actor_weights.pth' in the module directory.
    If found, it initializes the Actor and Actor-Target networks with these weights,
    placing the model in evaluation mode for inference.

    Returns:
        bool: True if weights were loaded successfully, False otherwise.
    """
    weights_path = os.path.join(os.path.dirname(__file__), "aegis_actor_weights.pth")
    if not os.path.exists(weights_path):
        print("[INFO] aegis_actor_weights.pth not found — using untrained DDPG actor.")
        print("       Run train_agent.py to pre-train, then restart the server.")
        return False
    try:
        agent.actor.load_state_dict(
            torch.load(weights_path, map_location=DEVICE, weights_only=True)
        )
        agent.actor_target.load_state_dict(agent.actor.state_dict())
        agent.actor.eval()
        print("[OK] Pre-trained DDPG Actor loaded from aegis_actor_weights.pth")
        return True
    except Exception as e:
        print(f"[WARN] Could not load actor weights: {e} — using untrained actor.")
        return False

_ddpg_pretrained = _try_load_pretrained_actor()


def utc_string(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def snapshot(info, run, step):
    # Keep hidden physical truth strictly internal; downstream consumers see reported fields only.
    public = {k: v for k, v in info.items() if k != "truth"}
    nodes = [
        dict(n, nodeId=i, generationKW=n["current_gen"], loadKW=n["current_load"],
             socPct=n["battery_soc"])
        for i, n in enumerate(public["nodes"])
    ]
    if len(nodes) != 15 or any(n["id"] != f"0xNode_{n['nodeId']}" for n in nodes):
        raise ValueError("Incomplete or conflicting node inventory")
    now = datetime.now(timezone.utc)
    fee = round(public["swapFee"] * 100, 3)
    record = {
        **public, "nodes": nodes, "events": public["slashEvents"],
        "schemaVersion": 1, "runId": run, "step": step, "eventId": f"{run}:{step}",
        "episode": (step - 1) // MAX_STEPS + 1,
        "episodeStep": (step - 1) % MAX_STEPS + 1,
        "timestamp": int(now.timestamp() * 1000), "observedAt": utc_string(now),
        "simTime": utc_string(SIM_START + timedelta(minutes=(step - 1) * 30)),
        "intervalHours": 0.5, "source": "engine",
        "units": {"power": "kW", "charge": "%", "fee": "bps", "energy": "Wh",
                  "stable": "micro-USDC", "price": "USDC/kWh"},
        "batterySoc": round(sum(n["socPct"] for n in nodes) / len(nodes), 3),
        "swapFee": fee, "feeBps": round(fee * 100, 1),
        "energyWh": round(public["energyReserve"] * 1000),
        "stableMinor": round(public["stableReserve"] * 1_000_000),
        "ddpgActive": True, "policyMode": "pretrained" if _ddpg_pretrained else "online",
        "settlementMode": "unavailable",
    }
    return json.dumps(record, allow_nan=False, separators=(",", ":"))


class CommandIdentity(BaseModel):
    commandId: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    expectedRunId: str | None = None


class Command(CommandIdentity):
    type: str


class Simulation:
    # All writers execute synchronously on the same ASGI loop, with no await
    # between choosing an effective step, mutating the environment and publishing.
    def __init__(self):
        self.run = str(uuid4())
        self.env = AegisEnv()
        self.obs, _ = self.env.reset()
        self.step = 0
        self.record = None
        self.commands = OrderedDict()
        self.listeners = set()

    def advance(self, manual=False):
        fee = agent.select_action(self.obs, explore=not manual and not _ddpg_pretrained)
        obs, reward, terminated, truncated, info = self.env.step(np.array([fee], dtype=np.float32))
        done = terminated or truncated
        agent.store(self.obs, fee, reward, obs, float(done))
        self.step += 1
        if not manual and not _ddpg_pretrained and self.step % TRAIN_EVERY == 0:
            agent.update()
        self.record = snapshot(info, self.run, self.step)
        self.obs = self.env.reset()[0] if done else obs
        for listener in self.listeners:
            listener.set()

    def command(self, req):
        if (req.expectedRunId is None) != (req.commandId is None):
            raise HTTPException(400, "Supply commandId and expectedRunId together")
        if req.expectedRunId is not None and req.expectedRunId != self.run:
            raise HTTPException(409, "Run changed, refresh the feed")
        command_id = req.commandId or str(uuid4())
        if command_id in self.commands:
            prior = self.commands[command_id]
            if prior["event"] != req.type:
                raise HTTPException(409, "Command ID conflict")
            return prior
        actions = {
            "cloud_cover": self.env.simulate_cloud_cover,
            "peak_demand": self.env.simulate_peak_demand,
            "malicious_actor": self.env.inject_malicious_actor,
            "delivery_fail": self.env.simulate_delivery_failure,
            "reset": self.env.reset_chaos,
        }
        if req.type not in actions:
            raise HTTPException(400, "Unknown chaos event")
        actions[req.type]()
        result = dict(status="cleared" if req.type == "reset" else "injected",
                      event=req.type, commandId=command_id, runId=self.run,
                      effectiveStep=self.step + 1)
        self.commands[command_id] = result
        if len(self.commands) > 512:
            self.commands.popitem(last=False)
        return result

    async def loop(self):
        clock = asyncio.get_running_loop()
        while True:
            start = clock.time()
            self.advance()
            await asyncio.sleep(max(0, TICK_INTERVAL - (clock.time() - start)))


@asynccontextmanager
async def lifespan(application):
    simulation = Simulation()
    application.state.simulation = simulation
    task = None if application.state.paused else asyncio.create_task(simulation.loop())
    try:
        yield
    finally:
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="Gridium engine", lifespan=lifespan)
app.state.paused = False  # test harness only, no public pause control
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/health")
async def health():
    sim = app.state.simulation
    return dict(status="ok", engine="Gridium", step=sim.step, runId=sim.run,
                ddpgMode="pretrained" if _ddpg_pretrained else "online")


def completed():
    record = app.state.simulation.record
    if record is None:
        raise HTTPException(503, "Waiting for first step")
    return record


@app.get("/state")
@app.get("/tick")
@app.get("/nodes")
async def state():
    return Response(completed(), media_type="application/json", headers={"Cache-Control": "no-store"})


@app.get("/market-state")
async def market_state():
    tick = json.loads(completed())
    return dict(tick, k=round(tick["energyReserve"] * tick["stableReserve"]), spotPrice=tick["price"])


@app.post("/step")
async def manual_step():
    app.state.simulation.advance(manual=True)
    return await state()


@app.post("/chaos/reset")
async def clear(identity: CommandIdentity | None = None):
    return await legacy_chaos("reset", identity)


@app.post("/chaos")
async def chaos(req: Command):
    return app.state.simulation.command(req)


@app.post("/chaos/{event}")
async def legacy_chaos(event: str, identity: CommandIdentity | None = None):
    return await chaos(Command(type=event, **(identity.model_dump() if identity else {})))


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    sim = app.state.simulation
    changed = asyncio.Event()
    sim.listeners.add(changed)
    if sim.record:
        changed.set()

    async def publish():
        while True:
            await changed.wait()
            changed.clear()
            await ws.send_text(sim.record)

    sender = asyncio.create_task(publish())
    try:
        while True:
            data = await ws.receive_json()
            if isinstance(data, dict) and "event" in data:
                try:
                    result = sim.command(Command.model_validate({**data, "type": data["event"]}))
                    await ws.send_json({"command": result})
                except (HTTPException, ValidationError) as error:
                    await ws.send_json({"error": getattr(error, "detail", "Invalid command")})
    except WebSocketDisconnect:
        pass
    finally:
        sim.listeners.discard(changed)
        sender.cancel()
        with suppress(asyncio.CancelledError, WebSocketDisconnect):
            await sender


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("AI_PORT", "8001")))
