"""Generate independent synthetic engine receipts and a balance oracle for the restore drill."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ai-engine"))
from main import Journal, QuoteRequest, Simulation, SwapRequest

root = Path(sys.argv[1])
sim = Simulation()
sim.journal = Journal(root / "engine.sqlite", sim)
for _ in range(48):
    sim.advance(manual=True)
quote = sim.quote(QuoteRequest(side="energy_to_stable", amountIn=100))
req = SwapRequest(side=quote["side"], amountIn=100, minAmountOut=0, commandId="T17",
                  step=48, expectedRunId=sim.run, quoteId=quote["quoteId"], nodeId=15)
receipt = sim.swap(req)
market = sim.env.market
items = []
while len(items) < sim.journal.seq:
    items.extend(sim.journal.page(len(items)))
(root / "oracle.json").write_text(json.dumps(dict(
    run=sim.run, seed=sim.seed, items=items, receipt=receipt, accounts=list(market.accounts.values()),
    energy=market.energy_wh, stable=market.stable_minor, fills=len(market.fills),
)), encoding="utf8")
sim.journal.db.close()
