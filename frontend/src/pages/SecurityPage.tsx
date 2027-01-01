import { useEffect, useState } from 'react'
import IncidentPage, { type Incident, type RequestCase } from './IncidentPage'

type Overview = { cases: Incident[], reasons: Record<string,string[]>, recommendations: boolean }
export default function SecurityPage({ role, request }: { role: string, request: RequestCase }) {
    const [data,setData] = useState<Overview>()
    const [selected,select] = useState('')
    const [failed,setFailed] = useState(false)
    const [refresh,reload] = useState(0)
    useEffect(() => {
        let active = true
        request<Overview>('/security').then(result => {
            if (active) { setData(result); setFailed(false) }
        }).catch(() => { if (active) setFailed(true) })
        return () => { active = false }
    }, [request,refresh])
    const cases = data?.cases ?? []
    const current = cases.find(c=>c.id===selected) ?? cases[0]
    return <section className="space-y-5">
        <div className="flex items-center justify-between">
            <h1 className="text-3xl font-semibold">Security operations</h1>
            <button className="rounded-lg border border-slate-600 px-4 py-2" onClick={()=>reload(refresh+1)}>Refresh cases</button>
        </div>
        {failed ? <p role="alert">Case data unavailable. Hold status unknown.</p> : !data ? <p>Loading cases…</p> :
            !current ? <p>No assigned cases. Grid health is unknown.</p> : <>
                <div className="flex flex-wrap gap-6 text-slate-300">
                    <span>◷ {cases.filter(c=>c.state!=='closed').length} unresolved</span>
                    <span>▣ {cases.filter(c=>c.state==='contained').length} active holds</span>
                    <span>Snapshot · refresh for new activity</span>
                </div>
                <div className="grid md:grid-cols-[17rem_1fr] gap-5">
                    <nav aria-label="Incidents" className="space-y-3">
                        {cases.map(c=><button key={c.id} onClick={()=>select(c.id)} aria-pressed={current.id===c.id}
                            className="block w-full text-left rounded-xl border border-slate-700 p-4 aria-pressed:border-sky-400 aria-pressed:bg-sky-950">
                            <strong>Node {c.node_id} · {c.state}</strong>
                            {c.timeline.flatMap(e=>e.alerts??[]).map((a,i)=><p key={i} className="text-amber-300">⚠ {a.severity} · {a.rule}</p>)}
                            <small>{new Date(c.last_seen).toLocaleString()}</small>
                        </button>)}
                    </nav>
                    <IncidentPage key={current.id+current.state} item={current} role={role} request={request}
                        reasons={data.reasons} recommendations={data.recommendations} refresh={()=>reload(refresh+1)}/>
                </div>
            </>}
    </section>
}
