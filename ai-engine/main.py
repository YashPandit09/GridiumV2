"""Gridium single-writer simulation service. Run one worker per lab."""
import asyncio
import json
import os
import time
from collections import OrderedDict, deque
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timedelta, timezone
import hmac
from pathlib import Path
from uuid import uuid4

import numpy as np
import uvicorn
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError

from aegis_env import AegisEnv, BASELINE_FEE_BPS, MAX_STEPS, FEATURE_ORDER
from policy_monitor import Monitor
from ddpg_agent import DDPGAgent, fee_to_bps
from market import MarketError
from journal import Journal
import breaker
from model_registry import DEFAULT_MANIFEST_PATH, load_approved_policy

TICK_INTERVAL = 0.5
TRAIN_EVERY = 20
ENABLE_ONLINE_LEARNING = os.getenv("ENABLE_ONLINE_LEARNING", "0") == "1"
# reset() observes hour 0.0 without consuming an interval; step 1 covers 00:00 UTC.
SIM_START = datetime(2000, 1, 1, 0, 0, tzinfo=timezone.utc)
COMPARISON_PATH = Path(__file__).resolve().parents[1] / "fixtures" / "policy-comparison.json"

agent = DDPGAgent()
_manifest_env = os.getenv("AI_MODEL_MANIFEST")
policy_controller = load_approved_policy(Path(_manifest_env) if _manifest_env else DEFAULT_MANIFEST_PATH)
_ddpg_pretrained = policy_controller.policy_mode == "pretrained"
if _ddpg_pretrained:
    print(f"[OK] Approved DDPG bundle loaded: {policy_controller.model_version}")
else:
    print(f"[INFO] DDPG fallback active ({policy_controller.fallback_reason}) — using fixed {BASELINE_FEE_BPS} bps baseline.")


def utc_string(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def snapshot(info, run, step, status=None):
    status = status or policy_controller.status()
    # Keep hidden physical truth and per-node dispatch bids internal.
    public = {k: v for k, v in info.items() if k not in ("truth", "dispatch")}
    dispatch = info.get("dispatch")
    if dispatch:
        public["dispatchSummary"] = {
            "physicalUnservedKwh": dispatch["physicalUnservedKwh"],
            "physicalSpillKwh": dispatch["physicalSpillKwh"],
            "deliveryConfirmed": False,
            "fillsExecuted": dispatch["fillsExecuted"],
            "marketBoughtWh": dispatch["marketBoughtWh"],
            "marketSoldWh": dispatch["marketSoldWh"],
            "unmetAfterMarketKwh": round(dispatch["unmetAfterMarketKwh"], 6),
            "spillAfterMarketKwh": round(dispatch["spillAfterMarketKwh"], 6),
        }
    nodes = [
        dict(n, nodeId=i, generationKW=n["current_gen"], loadKW=n["current_load"],
             socPct=n["battery_soc"])
        for i, n in enumerate(public["nodes"])
    ]
    if len(nodes) != 15 or any(n["id"] != f"0xNode_{n['nodeId']}" for n in nodes):
        raise ValueError("Incomplete or conflicting node inventory")
    now = datetime.now(timezone.utc)
    fee_bps = int(public.get("feeBps", round(public["swapFee"] * 10_000)))
    fee_pct = fee_bps / 100.0
    energy_wh = int(public.get("energyWh", round(public["energyReserve"] * 1000)))
    stable_minor = int(public.get("stableMinor", round(public["stableReserve"] * 1_000_000)))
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
        "swapFee": fee_pct, "feeBps": fee_bps,
        "energyWh": energy_wh, "stableMinor": stable_minor,
        "energyReserve": energy_wh / 1000.0,
        "stableReserve": stable_minor / 1_000_000.0,
        "ddpgActive": status["policyMode"] == "pretrained",
        "policyMode": status["policyMode"],
        "modelVersion": status["modelVersion"],
        "fallbackReason": status["fallbackReason"],
        "policyDecision": status.get("lastDecision"),
        "settlementMode": public.get("settlementMode", "simulated"),
    }
    return json.dumps(record, allow_nan=False, separators=(",", ":"))


def active_policy_mode() -> str:
    if ENABLE_ONLINE_LEARNING and not _ddpg_pretrained:
        return "online"
    return policy_controller.status()["policyMode"]


class CommandIdentity(BaseModel):
    commandId: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    expectedRunId: str | None = None


class Command(CommandIdentity):
    type: str


class QuoteRequest(BaseModel, strict=True, extra='forbid'):
    side: str
    amountIn: int = Field(ge=1)
    minAmountOut: int = Field(default=0, ge=0)


class SwapRequest(BaseModel, strict=True, extra='forbid'):
    commandId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    expectedRunId: str
    side: str
    amountIn: int = Field(ge=1)
    minAmountOut: int = Field(ge=0)
    step: int = Field(ge=0)
    nodeId: int = Field(ge=0, le=15)
    quoteId: str = Field(min_length=1, max_length=80)


class Simulation:
    # All writers execute synchronously on the same ASGI loop, with no await
    # between choosing an effective step, mutating the environment and publishing.
    def __init__(self):
        self.run = str(uuid4())
        self.env = AegisEnv()
        self.seed = int(self.run[:8], 16) % (2**31)
        self.obs, _ = self.env.reset(seed=self.seed, options={"run_id": self.run})
        self.step = 0
        self.last_fee_bps = 134
        self.record = None
        self.recent_ticks = deque(maxlen=8)
        self.commands = OrderedDict()
        self.listeners = set()
        self.journal = None
        self.env.market_paused = False
        self.served_kwh = None
        self.observed_at = time.monotonic()
        self.status = policy_controller.status(online_learning_enabled=ENABLE_ONLINE_LEARNING)
        reference = (policy_controller.manifest or {}).get("validationResults", {}).get("reference")
        self.monitor = Monitor(reference)

    def advance(self, manual=False):
        inputs = self.obs.copy()
        age = (time.monotonic() - self.observed_at) * 1000
        online = ENABLE_ONLINE_LEARNING and not _ddpg_pretrained
        if online and age < 1500 and self.env.observation_space.contains(inputs):
            started = time.monotonic()
            bps = fee_to_bps(agent.select_action(inputs, explore=not manual))
            decision = dict(mode="online", reason=None, feeFraction=bps / 10000,
                            feeBps=bps, feePct=bps / 100, clippedFeatures=[],
                            latencyMs=round((time.monotonic() - started) * 1000, 3))
        else:
            decision = policy_controller.select_fee(inputs, age_ms=age)
        fee = decision["feeFraction"]
        obs, reward, terminated, truncated, info = self.env.step(np.array([fee], dtype=np.float32))
        self.last_fee_bps = info["feeBps"]
        self.served_kwh = info["truth"]["served_load_kwh"]
        done = terminated or truncated
        if decision["mode"] == "online" and self.env.market.available():
            agent.store(self.obs, info["swapFee"], reward, obs, float(done))
        self.step += 1
        self.env.market_paused = breaker.blocked(self.env.market.policy)
        if decision["mode"] == "online" and not manual and self.env.market.available() and self.step % TRAIN_EVERY == 0:
            agent.update()
        self.monitor.observe(inputs, info, self.step, decision["mode"] == "pretrained")
        status = policy_controller.status(online_learning_enabled=online)
        if decision["mode"] == "online":
            status.update(policyMode="online", modelVersion="experimental-online", fallbackReason=None)
        status.update(
            lastDecision=dict(decision, observationAgeMs=round(age, 3)),
            lastInputs={name: float(x) if np.isfinite(x) else None for name, x in zip(FEATURE_ORDER, inputs.flat)},
            lastFeeBps=info["feeBps"], step=self.step, runId=self.run, drift=self.monitor.report,
            outcome=dict(info["rewardTerms"], reward=reward, price=info["price"],
                         physicalUnservedKwh=info["dispatch"]["physicalUnservedKwh"],
                         physicalSpillKwh=info["dispatch"]["physicalSpillKwh"]),
        )
        self.status = status
        self.record = snapshot(info, self.run, self.step, status)
        self.obs = self.env.reset(seed=self.seed + self.step // MAX_STEPS,
                                  options={"run_id": self.run, "preserve_market": True})[0] if done else obs
        self.observed_at = time.monotonic()
        if self.journal:
            self.journal.save(self, tick=True)
        self.recent_ticks.append((self.step, self.record))
        for listener in self.listeners:
            listener.set()

    def quote(self, req: QuoteRequest):
        if self.env.market_paused:
            raise HTTPException(409, "Market paused")
        try:
            return self.env.market.create_quote(
                req.side, req.amountIn, self.last_fee_bps,
                step=self.step, min_amount_out=req.minAmountOut,
            )
        except MarketError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc

    def swap(self, req: SwapRequest, actor="gateway", reconcile_only=False):
        if req.commandId.startswith("disp-"):
            raise HTTPException(400, "Reserved command prefix")
        prior = self.env.market.get_order(req.commandId)
        try:
            result = self.env.market.execute_swap(
                command_id=req.commandId,
                expected_run_id=req.expectedRunId,
                side=req.side,
                amount_in=req.amountIn,
                min_amount_out=req.minAmountOut,
                fee_bps=self.last_fee_bps,
                current_step=self.step,
                step=req.step,
                node_id=req.nodeId,
                quote_id=req.quoteId, reconcile_only=reconcile_only,
            )
        except MarketError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        if prior is None:
            self.env.market_paused = breaker.blocked(self.env.market.policy)
            if result["status"] == "filled":
                self.obs = self.env.refresh_market_observation()
            if self.journal:
                self.journal.save(self, actor=actor, request=req.model_dump())
        if result["status"] == "filled" or reconcile_only:
            return result
        raise HTTPException(422, detail=result)

    def command(self, req, actor="operator"):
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
        if self.journal:
            self.journal.save(self, command=result, actor=actor)
        return result

    async def loop(self):
        clock = asyncio.get_running_loop()
        while True:
            if self.journal and self.journal.failed:
                return
            start = clock.time()
            self.advance()
            await asyncio.sleep(max(0, TICK_INTERVAL - (clock.time() - start)))


@asynccontextmanager
async def lifespan(application):
    simulation = Simulation()
    filename = os.environ.get("GRIDIUM_JOURNAL")
    if (os.getenv("AUTH_REQUIRED") == "1" or os.getenv("RENDER") or os.getenv("IS_RENDER")) and len(ENGINE_SHARED_SECRET) < 32:
        raise RuntimeError("Protected lab needs a service key")
    if filename or os.getenv("DATABASE_URL") or __name__ == "__main__":
        port = int(os.getenv("AI_PORT", "8001"))
        default = COMPARISON_PATH.parents[1] / "reports" / f"engine-{port}.sqlite"
        simulation.journal = Journal(filename or default, simulation)
    application.state.simulation = simulation
    task = None if application.state.paused else asyncio.create_task(simulation.loop())
    try:
        yield
    finally:
        if task:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task
        if simulation.journal:
            simulation.journal.db.close()


app = FastAPI(title="Gridium engine", lifespan=lifespan)
app.state.paused = False  # test harness only, no public pause control
ENGINE_SHARED_SECRET = os.getenv("ENGINE_SHARED_SECRET", "")


@app.middleware("http")
async def require_service_key(request: Request, call_next):
    # Phase 7: when ENGINE_SHARED_SECRET is configured, direct unauthenticated calls cannot bypass the gateway.
    if request.headers.get("x-gridium-service-key") and not ENGINE_SHARED_SECRET:
        return JSONResponse(status_code=503, content={"detail": "Engine service configuration mismatch"})
    if ENGINE_SHARED_SECRET and request.url.path != "/health":
        provided = request.headers.get("x-gridium-service-key", "")
        if not hmac.compare_digest(provided, ENGINE_SHARED_SECRET):
            return JSONResponse(status_code=401, content={"detail": "Engine service authentication required"})
    journal = getattr(getattr(request.app.state, "simulation", None), "journal", None)
    if journal and journal.failed:
        return JSONResponse(status_code=503, content={"detail": "Journal fault. Restart from checkpoint"})
    return await call_next(request)


app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/health")
async def health():
    sim = app.state.simulation
    return dict(status="ok", engine="Gridium", step=sim.step, runId=sim.run,
                ddpgMode=sim.status["policyMode"],
                modelVersion=sim.status["modelVersion"],
                fallbackReason=sim.status["fallbackReason"],
                onlineLearningEnabled=ENABLE_ONLINE_LEARNING)


@app.get("/policy-status")
async def get_policy_status():
    sim = app.state.simulation
    return dict(sim.status, step=sim.step, runId=sim.run)


@app.get("/policy-comparison")
async def get_policy_comparison():
    if not COMPARISON_PATH.exists():
        raise HTTPException(503, "Policy comparison artifact unavailable")
    return json.loads(COMPARISON_PATH.read_text(encoding="utf-8"))


def completed():
    record = app.state.simulation.record
    if record is None:
        raise HTTPException(503, "Waiting for first step")
    return record


@app.get("/internal/ticks")
async def recent_ticks(runId: str, after: int, before: int):
    """Return immutable, completed frames strictly between two poll observations."""
    sim = app.state.simulation
    if runId != sim.run or after < 0 or before <= after or before > sim.step:
        raise HTTPException(409, "Invalid tick range or run")
    records = [record for step, record in sim.recent_ticks if after < step < before]
    return Response("[" + ",".join(records) + "]", media_type="application/json",
                    headers={"Cache-Control": "no-store"})


@app.get("/state")
@app.get("/tick")
@app.get("/nodes")
async def state():
    return Response(completed(), media_type="application/json", headers={"Cache-Control": "no-store"})


@app.get("/market-state")
async def market_state():
    tick = json.loads(completed())
    sim = app.state.simulation
    market = sim.env.market
    if not market.available():
        raise HTTPException(503, "Read-only ledger")
    return dict(tick, paused=sim.env.market_paused, k=market.k, spotPrice=market.spot_price, price=market.spot_price,
                marketRevision=len(market.fills), energyWh=market.energy_wh,
                stableMinor=market.stable_minor, energyReserve=market.energy_wh / 1000,
                stableReserve=market.stable_minor / 1_000_000,
                energyReserveWh=sim.env.market.energy_wh,
                stableReserveMinor=sim.env.market.stable_minor,
                settlementMode="simulated" if market.available() else "unavailable")


@app.post("/quote")
async def post_quote(req: QuoteRequest):
    return app.state.simulation.quote(req)


@app.post("/swap")
async def post_swap(req: SwapRequest, request: Request):
    if req.nodeId != 15 and (not ENGINE_SHARED_SECRET or request.headers.get("x-gridium-node") != str(req.nodeId)):
        raise HTTPException(403, "Household binding required")
    return app.state.simulation.swap(req, request.headers.get("x-gridium-actor", "gateway"))


@app.get("/internal/journal")
async def journal_page(after: int = 0):
    sim = app.state.simulation
    if not sim.journal:
        raise HTTPException(503, "Receipt journal disabled")
    return dict(runId=sim.run, seed=sim.seed, latest=sim.journal.seq, items=sim.journal.page(after))


@app.post("/internal/reconcile")
async def reconcile(req: SwapRequest, request: Request):
    # Never execute an unresolved intent. Seal absent IDs on the same writer as swaps.
    if not app.state.simulation.journal or (req.nodeId != 15 and not ENGINE_SHARED_SECRET):
        raise HTTPException(403, "Reconciliation unavailable")
    return app.state.simulation.swap(req, request.headers.get("x-gridium-actor", "gateway"), True)


@app.get("/swap/{command_id}")
async def get_swap(command_id: str):
    order = app.state.simulation.env.market.get_order(command_id)
    if order is None:
        raise HTTPException(404, "Order not found")
    return order


class PostingRequest(BaseModel, strict=True, extra='forbid'):
    postingId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,80}$")
    expectedRunId: str
    nodeId: int = Field(ge=0, le=15)
    kind: str
    amount: int = Field(ge=1)
    step: int = Field(ge=1)
    costMinor: int | None = Field(default=None, ge=0)


@app.post("/posting")
async def post_posting(req: PostingRequest, request: Request):
    sim = app.state.simulation
    if req.expectedRunId != sim.run:
        raise HTTPException(409, "Run changed, refresh the feed")
    if req.nodeId != 15 and (not ENGINE_SHARED_SECRET or request.headers.get("x-gridium-node") != str(req.nodeId)):
        raise HTTPException(403, "Household binding required")
    try:
        record = sim.env.market.post_movement(
            node_id=req.nodeId, kind=req.kind, amount=req.amount, step=req.step,
            posting_id=req.postingId, cost_minor=req.costMinor, current_step=sim.step,
        )
    except MarketError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    if sim.journal:
        sim.journal.save(sim, actor=request.headers.get("x-gridium-actor", "gateway"))
    return record


@app.get("/internal/terminal")
async def terminal_snapshot():
    sim = app.state.simulation
    tick = json.loads(completed())
    market = sim.env.market
    if not market.available() or (sim.journal and sim.journal.failed):
        raise HTTPException(503, "Ledger unavailable")
    fields = ("commandId", "deliveryId", "runId", "step", "nodeId", "status", "side",
              "amountIn", "amountOut", "feeBps", "feeAmount", "priceImpactBps", "sequence")
    accounts = {
        k: dict(v, collateralMinor=market.collateral.get(k, 0), shares=market.lp_shares.get(k, 0))
        for k, v in market.accounts.items()
    }
    return dict(runId=sim.run, step=sim.step, clock=tick["simTime"], feeBps=sim.last_fee_bps,
                energyReserveWh=market.energy_wh, stableReserveMinor=market.stable_minor,
                paused=sim.env.market_paused, accounts=accounts,
                postings=market.postings,
                fills=[dict({key: fill.get(key) for key in fields}, quotedOut=fill.get("quotedOut")) for fill in market.fills])


@app.get("/internal/risk")
async def risk_snapshot():
    sim = app.state.simulation
    market = sim.env.market
    tick = json.loads(completed())
    snapshot = await terminal_snapshot()
    liquidity = [
        {
            "id": p["postingId"],
            "runId": p["runId"],
            "step": p["step"],
            "before": p["beforeShares"],
            "after": p["afterShares"],
            "planned": False,
        }
        for p in market.postings
        if p["kind"] in ("sharesIn", "sharesOut") and "beforeShares" in p and "afterShares" in p
    ]
    return dict(snapshot, step=sim.step, policy=market.policy, pending=list(market.pending),
                liquidity=liquidity,
                rejected=[row["commandId"] for row in market.orders.values() if row.get("reason") == "Trading restricted"],
                deliveries=[d for d in market.deliveries if d["step"] == sim.step],
                physical=[{k: node[k] for k in ("nodeId", "loadKW", "generationKW", "socPct")} for node in tick["nodes"]],
                unmetKwh=tick["dispatchSummary"]["physicalUnservedKwh"],
                servedKwh=sim.served_kwh, fresh=current_market_tick(sim))


def current_market_tick(sim):
    if not sim.record or time.monotonic()-sim.observed_at >= 1.5:
        return False
    return 0 <= time.time()*1000-json.loads(sim.record)["timestamp"] < 1500


@app.get("/market-ledger")
async def get_market_ledger(limit: int = 50):
    return app.state.simulation.env.market.ledger_snapshot(limit=limit)


@app.post("/step")
async def manual_step():
    app.state.simulation.advance(manual=True)
    return await state()


@app.post("/chaos/reset")
async def clear(identity: CommandIdentity | None = None):
    return await legacy_chaos("reset", identity)


@app.post("/chaos")
async def chaos(req: Command, request: Request):
    return app.state.simulation.command(req, request.headers.get("x-gridium-actor", "operator"))


@app.post("/internal/market/{action}")
async def set_market(action: str, request: Request, body: dict):
    sim = app.state.simulation
    if not ENGINE_SHARED_SECRET or not sim.journal:
        raise HTTPException(403, "Private market control")
    try:
        decision = breaker.decide(sim, action, body, request.headers.get("x-gridium-actor", ""),
                                   current_market_tick(sim))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    result = dict(status="recorded", event="market_" + action, commandId=str(uuid4()),
                  runId=sim.run, effectiveStep=sim.step, decision=decision)
    sim.journal.save(sim, command=result, actor=request.headers["x-gridium-actor"])
    return dict(result, paused=sim.env.market_paused)


@app.post("/chaos/{event}")
async def legacy_chaos(event: str, identity: CommandIdentity | None = None):
    return app.state.simulation.command(Command(type=event, **(identity.model_dump() if identity else {})))


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    if ENGINE_SHARED_SECRET and not hmac.compare_digest(ws.headers.get("x-gridium-service-key", ""), ENGINE_SHARED_SECRET):
        await ws.close(code=1008)
        return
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
    host = os.getenv("AI_HOST", "127.0.0.1")
    if host != "127.0.0.1" and len(ENGINE_SHARED_SECRET) < 32:
        raise RuntimeError("A non-loopback engine needs a service key")
    uvicorn.run(app, host=host, port=int(os.getenv("AI_PORT", "8001")))
