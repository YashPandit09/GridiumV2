import {useCallback,useEffect,useState} from 'react'
import SurveillancePage,{type Alert} from './SurveillancePage'
type Report={
    metrics:{runId:string,step:number,intervals:number,gaps:number,returns:number,fills:number,volumeWh:number,
        volatility:number|null,drawdown:number|null,gross:number|null,participants:number,concentration:number|null,
        slippage:number|null,matched:number,feeWh:number,feeMinor:number,sellKwh:number|null,buyStable:number|null},
    policy:{state:string,nodeId:number|null,history:{step:number,state:string,actor:string,reason:string,nodeId:number|null,window:unknown}[]},
    outstanding:string[],rejected:string[],fresh:boolean,served:number|null,unmet:number,alerts:Alert[]
}
const pct=(n:number|null)=>n===null?'Unavailable':(100*n).toFixed(3)+'%'
const amount=(n:number|null,unit:string)=>n===null?'Unavailable':n.toFixed(3)+' '+unit

export default function RiskPage({request,readOnly=false}:{request:<T>(path:string,body?:object)=>Promise<T>,readOnly?:boolean}) {
    const [report,setReport]=useState<Report>()
    const [fault,setFault]=useState(false)
    const [busy,setBusy]=useState(false)
    const [notice,setNotice]=useState('')
    const [reason,setReason]=useState('')
    const [node,setNode]=useState(0)
    const refresh=useCallback(async()=>{
        try {
            const result=await request<Report>('/market/risk')
            setReport(old=>old && old.metrics.runId===result.metrics.runId &&
                (old.policy.history.length>result.policy.history.length ||
                 old.policy.history.length===result.policy.history.length && old.metrics.step>result.metrics.step)?old:result)
            setFault(false)
        } catch {setFault(true)}
    },[request])
    useEffect(()=>{
        const start=setTimeout(refresh,0)
        const id=setInterval(refresh,2000)
        return ()=>{clearTimeout(start);clearInterval(id)}
    },[refresh])
    if(!report) return <p>{fault?'Risk feed unavailable · verify freshness and reconcile before recovery':'Reading risk window…'}</p>
    const {metrics:m,policy:p,outstanding,rejected}=report
    const stale=fault||!report.fresh
    const actions=p.state==='normal'?['restrict','pause']:p.state==='restricted'?['pause','recover']:
        p.state==='paused'?['recover']:['pause','resume']
    async function control(action:string){
        setBusy(true)
        try {
            await request('/market/'+action,{runId:m.runId,version:p.history.length,nodeId:node,reason})
            setNotice('Decision recorded · '+action)
            setReason('')
        } catch {setNotice('Decision unconfirmed. Refresh and check outstanding orders.')}
        await refresh()
        setBusy(false)
    }
    return <section className="space-y-5 text-slate-100">
        <div className="flex flex-wrap gap-3 items-center">
            <h2 className="text-xl font-semibold">Market risk</h2>
            <strong className={'rounded-full px-3 py-1 capitalize '+(p.state==='normal'?'bg-emerald-950 text-emerald-300':'bg-amber-950 text-amber-200')}>
                {p.state}{p.nodeId!==null?' · Node '+p.nodeId:''}</strong>
            {stale && <strong className="text-amber-300">Stale · retain hold and verify feed</strong>}
        </div>
        <p className="text-sm text-slate-400 break-all">Run {m.runId} · Step {m.step} · {m.intervals} of 48 half-hours · {m.gaps} gaps · {m.returns} returns · {m.fills} fills · {m.volumeWh} Wh</p>
        <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {Object.entries({'Realized volatility':pct(m.volatility),'Maximum drawdown':pct(m.drawdown),
                'Gross energy exposure':amount(m.gross,'USDC'),'Largest volume share':pct(m.concentration),
                'Sell within 2%':stale?'Unavailable':amount(m.sellKwh,'kWh'),'Buy within 2%':stale?'Unavailable':amount(m.buyStable,'USDC'),
                'Adverse slippage':pct(m.slippage),'Active participants':m.participants,
                'Physical served':amount(report.served,'kWh'),'Unmet demand':amount(report.unmet,'kWh'),
                'Outstanding orders':outstanding.length,'Rejected by policy':rejected.length}).map(([label,v])=>
                <div key={label} className="bg-slate-950 p-3 rounded-xl"><dt className="text-xs text-slate-400">{label}</dt>
                    <dd className="text-lg tabular-nums">{v}</dd></div>)}
        </dl>
        <p className="text-sm text-slate-400">Simulated USDC · {m.matched} matched quotes · Fees {m.feeWh} Wh and {m.feeMinor} µUSDC · Historical loss estimate withheld until 100 consecutive losses are available.</p>
        <div className="rounded-xl border border-slate-700 p-4 space-y-3">
            <h3 className="font-semibold">Trading controls · local simulation</h3>
            <p>Pause at a 10% pool price decline within one step after 1 kWh. {p.state==='normal'?'Eligible orders can trade.':
                'New trades and liquidity changes blocked for '+(p.nodeId===null?'the pool.':'node '+p.nodeId+'. Other nodes can trade.')} Reads and physical service continue.</p>
            <p className="text-sm">Recovery requires a fresh feed, reconciled balances, no unresolved orders, operator review and a reason. Confirmed transfers stand. Unfilled quotes reserve nothing.</p>
            <details><summary>Order references and decision history</summary>
                <p className="break-all">Pending {outstanding.join(', ')||'none'} · Rejected {rejected.join(', ')||'none'}</p>
                {p.history.map((h,i)=><div key={i} className="py-2 break-all">Step {h.step} · {h.actor} · {h.state} {h.nodeId!==null?'node '+h.nodeId:''} · {h.reason}
                    {h.window!=null && <pre className="whitespace-pre-wrap text-xs">{JSON.stringify(h.window,null,2)}</pre>}</div>)}
            </details>
            {readOnly?<p>Sign in as an operator in the protected lab for market controls.</p>:<div className="flex flex-wrap gap-2 items-center">
                {p.state==='normal' && <label>Node <input type="number" min={0} max={15} value={node} onChange={e=>setNode(+e.target.value)} className="w-16 p-2 bg-slate-950"/></label>}
                <input aria-label="Decision reason" placeholder="Decision reason" value={reason} maxLength={200} onChange={e=>setReason(e.target.value)} className="bg-slate-950 rounded-lg p-2 flex-1"/>
                {actions.map(a=><button key={a} className="rounded-lg bg-sky-300 text-slate-950 px-4 py-2 disabled:opacity-50"
                    disabled={busy||reason.trim().length<3||(['recover','resume'].includes(a)&&(stale||!!outstanding.length))}
                    onClick={()=>control(a)}>{a} market</button>)}
            </div>}
            <p role="status">{notice}</p>
        </div>
        <SurveillancePage alerts={report.alerts}/>
    </section>
}
