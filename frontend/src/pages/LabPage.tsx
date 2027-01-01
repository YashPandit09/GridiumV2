import { useState } from 'react'
import report from '../../../fixtures/security-replay.json'

export default function LabPage() {
    const [scenario, select] = useState('disputed')
    const [reveal, setReveal] = useState(false)
    const run = report.runs.find(item => item.scenario === scenario)!
    return <section className="space-y-3 border-t border-slate-700 pt-4">
        <h2 className="text-xl font-semibold">Recorded resilience study</h2>
        <label>Scenario <select className="rounded bg-slate-800 p-2" value={scenario} onChange={event=>{
            select(event.target.value)
            setReveal(false)
        }}>{report.runs.map(item=><option key={item.scenario}>{item.scenario}</option>)}</select></label>
        <p>Seed {report.seed} · Node {run.node} · Interval 24 · {run.runId}</p>
        <p>Rule findings · {run.event.reasons.join(', ') || 'None'}</p>
        <p>Model score · {run.event.score?.toFixed(3) ?? 'Unavailable'} · {run.event.advisory?'Review requested':'Rules apply'}</p>
        <p>Disputed interval · Observation {run.observation} · Enforcement {run.enforced}</p>
        <p>Household demand {run.physicalLoadKWh.toFixed(2)} kWh · Hold {run.holdMinutes} minutes</p>
        <p>Order {run.order.amountIn} Wh · Enforced posted {run.settlements.enforcement.postedWh} Wh · Delivered {run.settlements.enforcement.deliveredWh} Wh · Final escrow {run.settlements.enforcement.finalEscrowWh} Wh · {run.settlements.enforcement.reconciled?'Reconciled':'Unreconciled'}</p>
        {run.recovery && <p>Recovery decision · {run.recovery} ({run.recoveryMode})</p>}
        <p className="text-xs text-slate-400">Held-out multi-day ({report.multiDay.dayCount} days) · Rules {report.multiDay.aggregateMatrix.rules.tp} TP / {report.multiDay.aggregateMatrix.rules.fp} FP / {report.multiDay.aggregateMatrix.rules.fn} FN · Rules + Isolation Forest {report.multiDay.aggregateMatrix.combined.tp} TP / {report.multiDay.aggregateMatrix.combined.fp} FP / {report.multiDay.aggregateMatrix.combined.fn} FN</p>
        <button className="underline text-sky-300" onClick={()=>setReveal(!reveal)}>{reveal?'Hide label':'Reveal fixture label'}</button>
        {reveal && <p>{run.label?'Incident':'Control'}</p>}
    </section>
}
