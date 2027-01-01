import { useState } from 'react'

type Entry = { evidence:string, at:string, action:string, actor:string, reason?:string, note?:string,
    observedAt?:string, reviewAt?:string, checks?:string, recovery?:{checks:string},
    alerts?:{rule:string,severity:string,expected?:unknown,observed?:unknown}[] }
export type Incident = { id:string, state:string, run_id:string, device:string|null, node_id:number, last_seen:string,
    impact?:{blockedOrders:string[]}, recoveryAlert?:boolean,
    timeline:Entry[], readings?:{observed_at:string,freshness:string,device_id:string,generation_kw:number,load_kw:number,soc_pct:number}[],
    orders?:{command_id:string,status:string,reason:string}[] }
export type RequestCase = <T>(path:string,data?:object)=>Promise<T>
const field = 'w-full rounded-lg bg-slate-950 border border-slate-600 p-2'
const button = 'rounded-lg bg-sky-300 text-slate-950 font-semibold px-4 py-2 disabled:opacity-50'
export default function IncidentPage({item,role,request,reasons,refresh,recommendations}:{
    item:Incident, role:string, request:RequestCase, reasons:Record<string,string[]>, refresh:()=>void, recommendations:boolean
}) {
    const [busy,setBusy] = useState(false)
    const [message,setMessage] = useState('')
    const actions = role==='analyst' ? [...(item.state==='opened'?['investigate']:[]),
        ...(['investigating','recovering'].includes(item.state)&&!item.recoveryAlert?['close']:[]),'correct'] :
        role==='operator' ? (item.state==='investigating'||(item.state==='recovering'&&item.recoveryAlert)?['hold']:item.state==='contained'?['release']:[]) : []
    const [action,setAction] = useState(actions[0])
    async function submit(name:string,data:object) {
        setBusy(true)
        try {
            const result = await request('/security/'+item.id+'/'+name,data)
            if (name==='export') {
                const link = document.createElement('a')
                link.href = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}))
                link.download = item.id+'.json'
                link.click()
                setTimeout(()=>URL.revokeObjectURL(link.href),1000)
            } else { setMessage('Recorded'); refresh() }
        } catch { setMessage('Unconfirmed. Refresh and check permissions, fresh readings and settlement status.') }
        finally { setBusy(false) }
    }
    return <article className="min-w-0 rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 break-words">
        <div className="flex flex-wrap justify-between gap-3">
            <h2 className="text-xl font-semibold">Node {item.node_id} · {item.device ?? 'Market'} · {item.state}</h2>
            <button disabled={busy} className={button} onClick={()=>submit('export',{})}>Export redacted case</button>
        </div>
        <p className="font-mono text-xs text-slate-400">Run {item.run_id} / Case {item.id}</p>
        {item.impact?.blockedOrders.map(id=><p key={id} className="text-amber-300">Rejected during hold · {id}</p>)}
        {item.readings && <details open><summary>Latest signed readings · UTC</summary>
            {item.readings.length===0 && <p>Freshness unknown</p>}
            {item.readings.map((r,i)=><p key={i} className="text-sm font-mono text-sky-200">{r.observed_at} · {r.freshness} · {r.device_id} · {r.generation_kw} kW solar · {r.load_kw} kW load · {r.soc_pct}% charge</p>)}
        </details>}
        {item.orders && <details><summary>Order history ({item.orders.length})</summary>
            {item.orders.map(o=><p key={o.command_id}>{o.command_id} · {o.status} {o.reason}</p>)}</details>}
        <h3 className="font-semibold">Evidence and decisions · UTC</h3>
        {item.timeline.map(e=><div key={e.evidence} className="border-l-2 border-sky-400 pl-4">
            <small className="text-slate-400">{e.at} · {e.actor} · {e.evidence.slice(0,8)}</small>
            <p>{e.action} {e.reason} {e.reviewAt && '· Review by '+e.reviewAt} {e.checks ?? e.recovery?.checks}</p>
            {e.alerts?.map(a=><p className="text-amber-300" key={a.rule}>⚠ {a.rule} · {a.severity}
                {a.expected!==undefined && ' · expected '+JSON.stringify(a.expected)+' · observed '+JSON.stringify(a.observed)}</p>)}
            {e.note && <p>Private note · {e.note}</p>}
        </div>)}
        {recommendations && item.state==='opened' && <p>Check meter calibration and nearby readings before assigning a cause.</p>}
        {actions.length>0 && <form className="space-y-3" onSubmit={e=>{
            e.preventDefault()
            void submit(action,Object.fromEntries(new FormData(e.currentTarget)))
        }}>
            <label>Decision<select className={field} value={action} onChange={e=>setAction(e.target.value)}>
                {actions.map(a=><option key={a}>{a}</option>)}</select></label>
            <label>Reason<select className={field} key={action} name="reason">
                {reasons[action].filter(r=>action!=='close'||item.state!=='investigating'||r==='False alarm').map(r=><option key={r}>{r}</option>)}</select></label>
            <label>Supporting evidence<select className={field} name="evidence">{item.timeline.map(e=>
                <option key={e.evidence} value={e.evidence}>{e.action} · {e.evidence.slice(0,8)}</option>)}</select></label>
            <textarea required maxLength={1200} className={field} name="note" aria-label="Private note"
                placeholder="Private note — alternatives, corroboration, impact, remaining risk and follow-up"/>
            <button disabled={busy} className={button}>Record {action}</button>
        </form>}
        <p role="status">{message}</p>
    </article>
}
