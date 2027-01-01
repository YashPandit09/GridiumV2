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
        {run.recovery && <p>Operator decision at recovery interval 25 · {run.recovery}</p>}
        <button className="underline text-sky-300" onClick={()=>setReveal(!reveal)}>{reveal?'Hide label':'Reveal fixture label'}</button>
        {reveal && <p>{run.label?'Incident':'Control'}</p>}
    </section>
}
