import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { chapters, project, type Reading } from '../tour.mjs'
import './tour.css'

const District=lazy(()=>import('../components/three/District'))
const labels=['Grid overview','Sale settled','Meter alert','Trading hold','New reading','Release','Results']
const titles=['Neighborhood grid','A sale settles','Above rated capacity','Settlement paused','Review the evidence','Trading restored','What changed?']
const stamp=(s:number)=>Math.floor(s/60)+':'+String(Math.floor(s)%60).padStart(2,'0')
const two=(v:number)=>v.toFixed(2)
const icons={
    play:'M7 4l12 8-12 8z', pause:'M8 5v14M16 5v14', next:'M6 5l10 7-10 7zM19 5v14',
    back:'M18 5L8 12l10 7zM5 5v14', reset:'M3 5v6h6M4 10a8 8 0 1 1 1 7',
    focus:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M10 12h4M12 10v4',
    list:'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
    sun:'M16 12a4 4 0 1 0-8 0 4 4 0 0 0 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
    bolt:'M14 2 5 14h6l-1 8 9-12h-6z', battery:'M2 6h17v12H2zM22 10v4M6 10v4m4-4v4m4-4v4',
    arrow:'M4 12h16m-6-6 6 6-6 6', cube:'m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
}
function Icon({name}:{name:keyof typeof icons}){
    return <svg width="18" height="18" viewBox="0 0 24 24" fill={name==='play'?'currentColor':'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={icons[name]}/></svg>
}
type Live={timestamp?:number,node?:Reading,run:string,step:number,sale?:string,controls:ReactNode}
type Props={join?:()=>void, login?:()=>void, joining?:boolean, error?:string, live?:Live, exit?:()=>void}
function FeedAge({timestamp}:{timestamp:number}){
    const [now,setNow]=useState(Date.now)
    useEffect(()=>{
        const timer=setInterval(()=>setNow(Date.now()),500)
        return ()=>clearInterval(timer)
    },[])
    return <span>{(Math.max(0,now-timestamp)/1000).toFixed(1)} s ago</span>
}
export default function Tour({join,login,joining,error,live,exit}:Props){
    const [seconds,setSeconds]=useState(0)
    const [playing,setPlaying]=useState(false)
    const [speed,setSpeed]=useState(1)
    const [selected,setSelected]=useState(live?14:0)
    const [focus,setFocus]=useState(false)
    const [reset,setReset]=useState(0)
    const [list,setList]=useState(false)
    const [motion,setMotion]=useState(()=>!matchMedia('(prefers-reduced-motion: reduce)').matches)
    const state=project(seconds)
    const {chapter,fill,blocked,decision}=state
    useEffect(()=>{
        const current=document.querySelector<HTMLElement>('.tour nav [aria-current]')
        if(current && current.parentElement){
            const nav=current.parentElement
            nav.scrollLeft+=current.getBoundingClientRect().left-nav.getBoundingClientRect().left-(nav.clientWidth-current.offsetWidth)/2
        }
    },[chapter])
    const held=!live&&state.held
    const nodes=live?(live.node?[live.node]:[]):state.nodes
    const own=nodes.find(n=>n.nodeId===selected)
    const step=live?live.step:state.step
    const run=live?live.run:state.run
    const flow=live?(live.sale&&live.node?14:null):state.flow?0:null
    const seek=(s:number)=>{
        setPlaying(false);setSeconds(s);setSelected(0);setFocus(s>=25&&s<66)
    }
    useEffect(()=>{
        if(!playing || seconds>=90)return
        const timer=setTimeout(()=>{
            const next=seconds+1
            if(next===12||next===25)setSelected(0)
            if(next===25||next===66)setFocus(next===25)
            setSeconds(next)
        },1000/speed)
        return ()=>clearTimeout(timer)
    },[playing,seconds,speed])
    const active=playing && seconds<90
    const total=(k:'generationKW'|'loadKW'|'socPct')=>nodes.reduce((a,n)=>a+n[k],0)
    const metric=(icon:'sun'|'bolt'|'battery',title:string,value:number,unit='kW')=>
        <div className={'reading '+icon}><Icon name={icon}/><div><small>{title}</small><strong>{nodes.length?two(value):'—'} <i>{unit}</i></strong></div></div>
    const explanation=[
        'Each step spans 30 minutes. Pins show net power in kW. Select any home to inspect its solar output, demand and battery. Play the tour to follow a sale and a meter investigation.',
        'Household 00 sold '+fill?.wh+' Wh. The pool credited '+((fill?.credit??0)/10000).toFixed(3)+' cents of simulated USDC. The '+fill?.fee+' Wh fee is included in the sale.',
        'Household 00 reported 28 kW against a 6 kW rating. The analyst disputed the reading and opened a calibration investigation. The grid still shows simulated generation.',
        blocked?'The gateway rejected this 100 Wh sale. No credit was issued. The physical grid kept running.':'An operator held new settlements for Household 00. Other homes could still trade.',
        decision==='denied'?'Release denied. The operator needs a new signed reading and reconciled balances.':'A fresh signed reading of 4 kW arrived. Trading stays paused until the operator verifies recovery.',
        'The operator verified calibration, reconciled balances and released the hold. The rejected sale stays rejected. Any new sale needs a new order.',
        'Sensor fault confirmed. Separate study of 170 cases (80 disputed) · incorrect settlement fell from 25 to 0 Wh per dispute, with 10 false holds. DDPG left 9.35 kWh/day more unmet than fixed fees (30 ordinary pairs).',
    ][chapter]
    return <section className={'tour'+(live?' live':'')} aria-label={live?'Live neighborhood':'Recorded neighborhood'}>
        <header>
            <a className="wordmark" href={live?'#market':'/'}><svg viewBox="0 0 36 36" width="34" height="34" aria-hidden><path fill="#54efca" d="M18 1 34 10 18 19 2 10zM2 15l16 9 16-9v6l-16 9L2 21z"/><path fill="#3b94ff" d="m2 25 16 9 16-9v3l-16 8-16-8z"/></svg>Gridium</a>
            <div className="navtag"><span/>{live?'Live market':'Incident replay'}</div>
            <div className="tour-actions">
                {exit&&<button onClick={exit}>Sign out</button>}
                {login&&<button onClick={login}>Sign in</button>}
                {join&&<button className="go" disabled={joining} onClick={join}>{joining?'Connecting…':'Try the live demo'}<Icon name="arrow"/></button>}
                {!live&&!join&&!login&&<a className="go" href="/">Dashboard <Icon name="arrow"/></a>}
            </div>
        </header>
        {error&&<p role="alert">{error}</p>}
        <div className="tour-layout">
            <div className="map-area">
                <div className="map-heading"><div><small>{live?'Synthetic market':'15 households  /  Synthetic replay'}</small>
                    <h1>{live?'Household 14':titles[chapter]}</h1></div>
                    <div className="view-tools">
                        <button title="Focus household" aria-label="Focus household" aria-pressed={focus} disabled={list} onClick={()=>setFocus(!focus)}><Icon name="focus"/></button>
                        <button title="Reset view" aria-label="Reset view" disabled={list} onClick={()=>{setFocus(false);setReset(r=>r+1)}}><Icon name="reset"/></button>
                        <button title="Switch view" aria-label={list?'3D view':'List view'} onClick={()=>setList(!list)}><Icon name={list?'cube':'list'}/></button>
                    </div>
                </div>
                <div className="viewport">
                    {list?<div className="node-list" aria-label="Household readings">{nodes.map(n=><button key={n.nodeId} aria-pressed={selected===n.nodeId} onClick={()=>setSelected(n.nodeId)}>
                        <b>Household {n.nodeId}</b> {two(n.generationKW)} kW solar · {two(n.loadKW)} kW load · {two(n.socPct)}% charge
                    </button>)}</div>:<Suspense fallback={<p role="status">Preparing neighborhood…</p>}>
                        <District readings={nodes} selected={selected} select={setSelected} held={held} flow={flow} delivery={live?live.sale:fill?.deliveryId}
                            focus={focus} reset={reset} motion={motion} interval={live?undefined:state.interval} fallback={()=>setList(true)}/>
                    </Suspense>}
                </div>
                <div className="map-key"><span>Surplus</span><span>Deficit</span><span>Market fill</span><span>Market pool</span>
                    <button aria-pressed={!motion} onClick={()=>setMotion(!motion)}>{motion?'Reduce motion':'Enable motion'}</button></div>
            </div>
            <aside>
                <div className="run-line"><small>{live?(live.node?'Live feed':'Waiting / gap'):'Recorded'}</small>{live?.timestamp&&<FeedAge timestamp={live.timestamp}/>}<span>Step {step||'—'}</span></div>
                <h2>{live?'Your telemetry':'Grid telemetry'}</h2>
                <div className="metrics">
                    {metric('sun','Generation',total('generationKW'))}
                    {metric('bolt','Demand',total('loadKW'))}
                    {metric('battery',live?'Battery':'Avg. battery',total('socPct')/nodes.length,'%')}
                </div>
                {!live&&own&&<div className="home-data">
                    <div><strong>Household {String(selected).padStart(2,'0')}</strong><span className={held&&selected===0?'warn':''}>{held&&selected===0?'On hold':own.generationKW>=own.loadKW?'Surplus':'Deficit'}</span></div>
                    <p>{two(own.generationKW)} kW solar · {two(own.loadKW)} kW load</p>
                    <div className="charge"><div><span style={{width:own.socPct+'%'}}/></div>{own.socPct.toFixed(1)}%</div>
                </div>}
                {live?<div className="live-controls">{live.controls}<p>Shared synthetic household. Only your household’s readings are visible.</p></div>:
                <div className="story" aria-live="polite">
                    <small>{String(chapter+1).padStart(2,'0')} / 07 · {labels[chapter]}</small>
                    <p>{explanation}</p>
                    {chapter===1&&fill&&<code>Receipt {fill.deliveryId}<br/>−100 Wh · +{(fill.credit/1e6).toFixed(6)} USDC</code>}
                    {blocked&&chapter<6&&<code>Rejected · Household 00 · Settlement hold · {blocked}</code>}
                    {chapter===6&&<a href="https://github.com/YashPandit09/GridiumV2/blob/main/experiments/results/v2/results.md" target="_blank" rel="noreferrer">Paired difference −25 Wh · 95% CI −25 to −25 ↗</a>}
                </div>}
                <div className="run-id" title={run}>Run {run?.slice(0,8)||'—'} {live?'· Synthetic balances':'· Fee '+state.fee+' bps'}</div>
            </aside>
        </div>
        {!live&&<footer>
            <div className="transport">
                <button aria-label="Previous chapter" disabled={!chapter} onClick={()=>seek(chapters[chapter-1])}><Icon name="back"/></button>
                <button className="play" aria-label={active?'Pause replay':'Play replay'} onClick={()=>{if(seconds===90)seek(0);setPlaying(!active)}}><Icon name={active?'pause':'play'}/></button>
                <button aria-label="Next chapter" disabled={chapter===6} onClick={()=>seek(chapters[chapter+1])}><Icon name="next"/></button>
                <time>{stamp(seconds)} <span>/ 1:30</span></time>
                <input aria-label="Incident time" aria-valuetext={stamp(seconds)+' · '+labels[chapter]} type="range" min={0} max={90} value={seconds} onChange={e=>seek(Number(e.target.value))}/>
                <select aria-label="Playback speed" value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[.5,1,2,4].map(x=><option key={x} value={x}>{x}×</option>)}</select>
            </div>
            <nav aria-label="Incident chapters">{labels.map((name,i)=><button key={name} aria-current={i===chapter?'step':undefined} onClick={()=>seek(chapters[i])}><span>{String(i+1).padStart(2,'0')}</span>{name}</button>)}</nav>
        </footer>}
    </section>
}
