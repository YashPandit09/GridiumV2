import {useEffect,useRef,useState} from 'react'
import {CandlestickSeries,ColorType,createChart,type UTCTimestamp} from 'lightweight-charts'
import DepthChart,{type Depth} from './charts/DepthChart'

const base = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV?'http://127.0.0.1:8000':location.origin)
type Candle={time:number,open:number,high:number,low:number,close:number,volumeWh:number,valueMinor:number}
type Fill={nodeId:number,commandId:string,deliveryId:string,step:number,side:string,price:number,energyWh:number,
    stableMinor:number,feeAmount:number,feeUnit:string,priceImpactBps?:number}
type Account={nodeId:number,mark:number|null,markAgeMs:number|null,stableMinor:number,energyWh:number,feeWh:number,feeMinor:number,realizedMinor:number|null,
    unrealizedMinor:number|null,average:number|null,collateralMinor:number,shares:number,stale:boolean,cashFlowMinor:number,fills:Fill[]}
type Snapshot={runId:string,step?:number,clock:number,slot:string,last?:{time:number,price:number},candles:Candle[],
    depth?:Depth,account?:Account,fills:Fill[]}
const panel='rounded-xl bg-slate-900 border border-slate-700 p-5'
const stable=(v:number|null)=>v===null?'Unknown':(v/1e6).toFixed(6)
function download(name:string,value:unknown){
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}))
    link.download=name+'.json'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
function PriceChart({candles}:{candles:Candle[]}) {
    const ref=useRef<HTMLDivElement>(null)
    const series=useRef<ReturnType<typeof mount> | null>(null)
    function mount(el:HTMLDivElement) {
        const chart=createChart(el,{autoSize:true,layout:{background:{type:ColorType.Solid,color:'#0f172a'},textColor:'#94a3b8'},
            grid:{vertLines:{color:'#1e293b'},horzLines:{color:'#1e293b'}},timeScale:{timeVisible:true}})
        const prices=chart.addSeries(CandlestickSeries,{priceFormat:{type:'price',precision:6,minMove:0.000001}})
        return {chart,prices}
    }
    useEffect(()=>{
        const view=mount(ref.current!)
        series.current=view
        return ()=>view.chart.remove()
    },[])
    useEffect(()=>{
        const data=candles.map(c=>{
            const time=c.time/1000 as UTCTimestamp
            return c.open===undefined?{time}:{time,open:c.open,high:c.high,low:c.low,close:c.close}
        })
        series.current?.prices.setData(data)
        if(data.length<50) series.current?.chart.timeScale().fitContent()
    },[candles])
    return <div className="h-56" ref={ref}/>
}

function History({fills,token,worked}:{fills:Fill[],token?:string,worked:boolean}) {
    const selected=new URLSearchParams(location.search).get('fill')
    return <div className="max-h-56 overflow-y-auto space-y-1 text-xs tabular-nums">
        {[...fills].reverse().sort((a,b)=>Number(b.deliveryId===selected)-Number(a.deliveryId===selected)).map(f=>{
            const buy=f.side==='stable_to_energy'
            return <details key={f.deliveryId} open={selected===f.deliveryId} className="rounded-lg p-2 open:bg-sky-950">
                <summary className="cursor-pointer">Step {f.step} · Node {f.nodeId} · {buy?'Pool → household':'Household → pool'} · {f.energyWh/1000} kWh @ {f.price.toFixed(6)}</summary>
                <p className="my-2 break-all">Order {f.commandId} · Delivery {f.deliveryId} · {stable(f.stableMinor)} USDC · Paid fee {f.feeAmount} {f.feeUnit}
                    {f.priceImpactBps!==undefined && ' · Impact '+f.priceImpactBps+' bps'}</p>
                {!worked && !token && f.nodeId<15 && <div className="flex gap-4">
                    <a className="underline text-sky-300" href={'/node/'+f.nodeId+'?fill='+encodeURIComponent(f.deliveryId)}>Inspect node {f.nodeId}</a>
                    <a className="underline text-emerald-300" href={'/overview?fill='+encodeURIComponent(f.deliveryId)+'&node='+f.nodeId+'&side='+encodeURIComponent(f.side)}>Show on grid</a>
                </div>}
            </details>
        })}
    </div>
}

function PostingForm({runId,nodeId,step,onDone}:{runId:string,nodeId:number,step:number,onDone:()=>void}) {
    const [kind,setKind]=useState('deposit')
    const [amount,setAmount]=useState('1000000')
    const [status,setStatus]=useState('')
    async function submit(e:React.FormEvent){
        e.preventDefault()
        setStatus('Posting…')
        try {
            const response=await fetch(base+'/terminal/posting',{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({postingId:crypto.randomUUID(),expectedRunId:runId,nodeId,kind,amount:Number(amount),step})})
            if(!response.ok) throw Error()
            setStatus('Recorded '+kind)
            onDone()
        } catch { setStatus('Posting rejected or unavailable') }
    }
    return <details className="mt-4 text-xs">
        <summary className="cursor-pointer text-sky-300 underline">Record simulated ledger movement</summary>
        <form onSubmit={submit} className="mt-3 flex flex-wrap items-center gap-2">
            <select aria-label="Movement kind" className="rounded bg-slate-800 px-2 py-1" value={kind} onChange={e=>setKind(e.target.value)}>
                {['deposit','withdrawal','lock','release','sharesIn','sharesOut','transferIn','transferOut','expiry','delivery'].map(k=>
                    <option key={k} value={k}>{k}</option>)}
            </select>
            <input aria-label="Movement amount" className="w-32 rounded bg-slate-800 px-2 py-1 tabular-nums" type="number" min="1" step="1" value={amount} onChange={e=>setAmount(e.target.value)}/>
            <button className="rounded bg-sky-300 px-3 py-1 font-semibold text-slate-950" type="submit">Post</button>
            <span role="status" className="text-slate-300">{status}</span>
        </form>
    </details>
}

export default function MarketTerminal({runId,nodeId,token,step,worked=false}:{runId:string,nodeId?:number,token?:string,step?:number,worked?:boolean}) {
    const [snapshot,setSnapshot]=useState<Snapshot>()
    const [error,setError]=useState(false)
    const [reload,setReload]=useState(0)
    const path=worked?'/terminal/worked':step!==undefined?'/terminal/replay/'+encodeURIComponent(runId)+'/'+step:
        nodeId===undefined?'/terminal':'/terminal/node/'+nodeId
    useEffect(()=>{
        let active=true
        let timer:number
        const controller=new AbortController()
        async function refresh(){
            try {
                const response=await fetch(base+path,{headers:token?{Authorization:'Bearer '+token}:{},
                    signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])})
                if(!response.ok) throw Error()
                const data:Snapshot=await response.json()
                if(data.runId!==runId) throw Error()
                if(active){setSnapshot(data);setError(false)}
            } catch {if(active)setError(true)}
            if(active && !worked && step===undefined) timer=window.setTimeout(refresh,2000)
        }
        void refresh()
        return ()=>{active=false;controller.abort();clearTimeout(timer)}
    },[path,runId,step,token,worked,reload])
    const data=snapshot?.runId===runId?snapshot:undefined
    if(!data) return <p className="text-sm text-slate-400">{error?'Confirmed ledger unavailable':'Reading confirmed ledger…'}</p>
    const c=data.candles.at(-1)
    const a=data.account
    const age=data.last?(data.clock-data.last.time)/60000:null
    return <section className="space-y-4 text-slate-100" data-testid="terminal">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span>{worked?'Worked fixtures':'Simulated USDC'} · {runId} · {data.slot} · {new Date(data.clock).toISOString()}</span>
            {error && <strong role="alert" className="text-amber-300">Stale · last confirmed snapshot</strong>}
            <button className="ml-auto text-sky-300 underline" onClick={()=>download('statement-'+runId,{...data,stale:error})}>Export statement</button>
            {data.fills.length>0 && <button className="text-sky-300 underline" onClick={()=>download('fills-'+runId,data.fills)}>Export fills</button>}
        </div>
        {nodeId===undefined && <>
            <div className={'grid gap-4 '+(data.depth&&!error?'lg:grid-cols-[1.5fr_1fr]':'')}>
                <section className={panel+' min-w-0'}>
                    <h3 className="text-sm font-semibold">Executed price · USDC / kWh · 30 min</h3>
                    <div className="flex items-baseline gap-3 my-2">
                        <strong className="text-2xl tabular-nums">{data.last?.price.toFixed(6)??'No fills'}</strong>
                        {age!==null && <span className="text-xs text-slate-400">{age} min ago {age>60?'· Stale mark':''}</span>}
                    </div>
                    {c?.open!==undefined ? <p className="text-xs text-slate-300 tabular-nums">
                        O {c.open.toFixed(6)} · H {c.high.toFixed(6)} · L {c.low.toFixed(6)} · C {c.close.toFixed(6)}
                        <br/>Volume {c.volumeWh/1000} kWh · Value {stable(c.valueMinor)} USDC</p> : <p>No fills this interval</p>}
                    {data.last && <PriceChart key={data.runId} candles={data.candles}/>}
                    <small className="text-slate-400">{data.candles.filter(v=>v.open===undefined).length} empty intervals in view</small>
                </section>
                {data.depth&&!error && <DepthChart depth={data.depth}/>}
            </div>
            {data.fills.length>0 && <section className={panel}><h3 className="mb-2">Confirmed fills · {data.fills.length}</h3>
                <History fills={data.fills} token={token} worked={worked||step!==undefined}/></section>}
        </>}
        {a && <section className={panel}>
            <h3 className="font-semibold mb-4">{worked?'Separate weighted-average example':'Node '+a.nodeId+' · weighted average'} · simulated USDC</h3>
            <dl className="grid gap-4 grid-cols-2 lg:grid-cols-3 mb-4">
                {Object.entries({'Inventory':a.energyWh/1000+' kWh','Stable balance':stable(a.stableMinor),'Average / kWh':a.average?.toFixed(6)??'Unknown basis',
                    'Realized':stable(a.realizedMinor),'Unrealized':error||a.stale?'Stale mark':stable(a.unrealizedMinor),
                    'External cash flow':stable(a.cashFlowMinor),'Paid fees':a.feeWh+' Wh · '+a.feeMinor+' µUSDC',
                    'Collateral':stable(a.collateralMinor),'LP shares':a.shares}).map(([key,value])=>
                        <div key={key}><dt className="text-xs text-slate-400">{key}</dt><dd className="tabular-nums">{value}</dd></div>)}
            </dl>
            <p className="text-xs text-slate-400 mb-2">Last mark {a.mark?.toFixed(6)??'unavailable'} USDC / kWh · {a.markAgeMs===null?'No fills':Math.floor(a.markAgeMs/60000)+' min ago'}</p>
            <History fills={a.fills} token={token} worked={worked}/>
            {!worked && !token && nodeId!==undefined && step===undefined && <PostingForm runId={runId} nodeId={nodeId} step={Math.max(1,data.step??data.candles.length)} onDone={()=>setReload(r=>r+1)}/>}
        </section>}
    </section>
}
