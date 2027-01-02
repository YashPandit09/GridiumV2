import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode, type FormEvent } from 'react'
import { io, type Socket } from 'socket.io-client'
import fixture from '../../fixtures/tick-v1.json'

const Tour = lazy(() => import('./pages/Tour'))
const SecurityPage = lazy(() => import('./pages/SecurityPage'))
const LabPage = lazy(() => import('./pages/LabPage'))
const ComparisonPage = lazy(() => import('./pages/ComparisonPage'))
const RiskPage = lazy(() => import('./pages/RiskPage'))
const MarketTerminal = lazy(() => import('./components/MarketTerminal'))
const ChainExplorer = lazy(() => import('./pages/ChainExplorer'))
const EvidenceCheck = lazy(() => import('./pages/ZkTerminalPage').then(m=>({default:m.EvidenceCheck})))
const ReplayPage = lazy(() => import('./pages/ReplayPage'))

const base = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : window.location.origin)
const panel = 'rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-5'
const field = 'block w-full rounded-lg bg-slate-950 border border-slate-600 p-3 mt-1 text-white'
const button = 'rounded-lg bg-sky-300 text-slate-950 font-semibold px-4 py-2 hover:bg-sky-200 disabled:opacity-50'

type Session = { userId: string, token: string, csrfToken: string, expiresAt: string, role: string, nodeId: number | null }
type Frame = { timestamp:number, step: number, runId: string, feeBps?: number, nodes?: typeof fixture.nodes, energyWh?: number, stableMinor?: number }
type Identity = { sessions: { userId: string, role: string, sessionId: string }[], events: { eventId: string, type: string, actor: string }[] }

class RejectedOrder extends Error {
    readonly commandId: string
    constructor(commandId: string, reason: string) { super(reason); this.commandId = commandId }
}

async function api<T>(path: string, session?: Session, data?: object): Promise<T> {
    const response = await fetch(base + path, {
        method: data ? 'POST' : 'GET',
        headers: {
            ...(data ? { 'Content-Type': 'application/json' } : {}),
            ...(session ? { Authorization: 'Bearer ' + session.token, 'X-CSRF-Token': session.csrfToken } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
        signal: AbortSignal.timeout(6000),
    })
    if (path === '/execute-trade' && response.status === 422) {
        const { detail } = await response.json()
        if ((detail?.status === 'rejected' || detail?.status === 'expired') &&
            data && 'commandId' in data && typeof data.commandId === 'string' && detail.commandId === data.commandId) {
            throw new RejectedOrder(detail.commandId, detail.reason)
        }
    }
    if (!response.ok) throw new Error('Request failed')
    return response.json()
}

function Administration({ session }: { session: Session }) {
    const [identity, setIdentity] = useState<Identity>()
    const [message, setMessage] = useState('')
    async function update(path?: string, data?: object) {
        try {
            if (path) await api(path, session, data)
            setIdentity(await api<Identity>('/identity', session))
            setMessage(path ? 'Change recorded' : 'Records refreshed')
        } catch { setMessage('Could not confirm the change. Refresh records before retrying.') }
    }
    function device(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const deviceId = String(form.get('meter'))
        const registrationVersion = Number(form.get('version'))
        if ((event.nativeEvent as SubmitEvent).submitter?.id === 'revoke') {
            void update('/devices/' + encodeURIComponent(deviceId) + '/revoke', { registrationVersion })
        } else {
            void update('/devices/enroll', { deviceId, registrationVersion, nodeId: Number(form.get('node')), publicKeyPem: form.get('pem') })
        }
    }
    return <div className={panel}>
        <h2 className="text-xl font-semibold">Meter registration</h2>
        <form onSubmit={device} className="space-y-4">
            <label>Meter ID<input className={field} name="meter" required /></label>
            <label>Registration version<input className={field} type="number" min="1" name="version" defaultValue="1" required /></label>
            <label>Household node<input className={field} type="number" min="0" max="14" name="node" defaultValue="0" /></label>
            <label>Public key (PEM)<textarea className={field} name="pem" /></label>
            <button className={button}>Enroll or rotate</button> <button id="revoke" className={button}>Revoke meter</button>
        </form>
        <p role="status">{message}</p>
        <button className={button} onClick={() => update()}>Refresh sessions and identity log</button>
        {identity?.sessions.map(s => <div key={s.sessionId} className="flex justify-between">
            {s.userId} · {s.role}
            <button onClick={() => update('/auth/sessions/' + s.sessionId + '/revoke', {})}>Revoke session</button>
        </div>)}
        {identity?.events.map(e => <p key={e.eventId}>{e.type} · {e.actor}</p>)}
    </div>
}

function Workspace({ session, close }: { session: Session, close: () => void }) {
    const request = useCallback(<T,>(path: string,data?: object)=>api<T>(path,session,data),[session])
    const canReview = ['operator','analyst','auditor'].includes(session.role)
    const [soc,setSoc] = useState(session.role==='analyst' || (canReview && location.pathname==='/soc'))
    const [frame, setFrame] = useState<Frame>()
    const [socket, setSocket] = useState<Socket>()
    const [notice, setNotice] = useState('')
    const [busy, setBusy] = useState(false)
    const [sale,setSale]=useState<{run:string,id:string}>()
    useEffect(()=>{
        if (!sale) return
        const timer=setTimeout(()=>setSale(undefined),4000)
        return ()=>clearTimeout(timer)
    },[sale])
    const [pending, setPending] = useState<string>()
    useEffect(() => {
        const connection = io(base, { auth: { token: session.token }, transports: ['websocket'], reconnection: false })
        const timer = setTimeout(close, Math.max(0, Date.parse(session.expiresAt) - Date.now()))
        connection.on('connect', () => setSocket(connection))
        let stale: ReturnType<typeof setTimeout>
        let previous: Frame | undefined
        connection.on('simulation_tick', (tick: Frame) => {
            if(previous && previous.runId===tick.runId && tick.step<=previous.step)return
            if(session.userId!=='gridium-visitor'){setFrame(tick);return}
            const gap=previous && previous.runId===tick.runId && tick.step!==previous.step+1
            previous=tick
            clearTimeout(stale)
            const age=Date.now()-tick.timestamp
            if(gap || !Number.isFinite(age) || age>=3000 || age < -3000){
                setFrame(undefined)
                setSale(undefined)
                return
            }
            setFrame(tick)
            stale=setTimeout(()=>{setFrame(undefined);setSale(undefined)},3000-Math.max(age,0))
        })
        connection.on('feed_status', () => {setFrame(undefined);setSale(undefined)})
        connection.on('auth_revoked', close)
        connection.on('disconnect', close)
        connection.on('connect_error', close)
        return () => { clearTimeout(stale); clearTimeout(timer); connection.removeAllListeners(); connection.disconnect() }
    }, [session, close])

    async function sell() {
        if (!frame || busy) return
        if(session.userId==='gridium-visitor' && Date.now()-frame.timestamp>=3000)return
        setBusy(true)
        setSale(undefined)
        let submitted=false
        try {
            const terms = { side: 'energy_to_stable', amountIn: 100, minAmountOut: 1 }
            const q = await api<{ quoteId: string, step: number, runId: string }>('/quote', session, terms)
            if (q.runId!==frame.runId) { setNotice('Run changed. Request another quote.'); return }
            const commandId = crypto.randomUUID()
            setPending(commandId)
            submitted=true
            const fill = await api<{ deliveryId: string }>('/execute-trade', session, {
                ...terms, commandId, quoteId: q.quoteId, step: q.step, expectedRunId: q.runId, nodeId: session.nodeId,
            })
            if (!fill.deliveryId?.startsWith('dlv-'+q.runId.slice(0,8)+'-')){
                setNotice('Trade unconfirmed. Check the original order.')
                return
            }
            setPending(undefined)
            setSale({run:q.runId,id:fill.deliveryId})
            setNotice('Filled · ' + fill.deliveryId)
        } catch (error) {
            if (error instanceof RejectedOrder) {
                setPending(undefined)
                setNotice('Rejected · ' + error.message + ' · ' + error.commandId)
            } else if(!submitted) setNotice('Quote unavailable. No order was submitted.')
            else setNotice('Trade unconfirmed. Check the original order before submitting another.')
        }
        finally { setBusy(false) }
    }

    async function check() {
        try {
            const result = await api<{ status: string }>('/swap/' + pending, session)
            setNotice('Order ' + result.status)
            if (['filled', 'expired', 'rejected'].includes(result.status)) setPending(undefined)
        } catch { setNotice('No confirmed result yet') }
    }

    useEffect(()=>{
        if(!pending && !busy)return
        const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true}
        window.addEventListener('beforeunload',warn)
        return ()=>window.removeEventListener('beforeunload',warn)
    },[pending,busy])
    const own = frame?.nodes?.find(n => n.nodeId === session.nodeId)
    if(session.userId==='gridium-visitor' && session.nodeId===14 && location.pathname==='/'){
        return <Suspense fallback={<p>Loading live market…</p>}>
            <Tour live={{timestamp:frame?.timestamp,node:own,run:frame?.runId??'',step:frame?.step??0,
                sale:sale && sale.run===frame?.runId?sale.id:undefined,
                controls:<>
                    {pending?<button onClick={check} disabled={busy}>Check original order</button>:
                        <button className="go" onClick={sell} disabled={busy||!own}>Simulate sale of 100 Wh</button>}
                    <p role="status">{notice||(!own?'Waiting for a fresh update':'Simulator only · No real funds')}</p>
                    <a href="#market">Market &amp; receipts ↓</a>
                </>}} exit={async()=>{
                    if((pending||busy)&&!window.confirm('An order is unconfirmed. Sign out and leave this order behind?'))return
                    try {await api('/auth/logout',session,{})} catch { /* session ends locally */ }
                    close()
                }}/>
            <div id="market" className="mx-auto max-w-6xl p-6">
                {frame&&<MarketTerminal key={frame.runId} runId={frame.runId} token={session.token} nodeId={14}/>}
            </div>
        </Suspense>
    }
    return <div className="mx-auto max-w-6xl p-6 space-y-5">
        <header className="flex items-center gap-4 flex-wrap border-b border-slate-700 pb-5">
            <strong className="text-2xl">Gridium</strong>
            {canReview && session.role!=='analyst' && <button onClick={()=>{
                history.replaceState(null,'',soc?'/':'/soc')
                setSoc(!soc)
            }}>{soc?'Workspace':'Security operations'}</button>}
            <span className="text-sky-300">{session.role} · {session.userId}</span>
            <button className={button + ' ml-auto'} onClick={async () => {
                try { await api('/auth/logout', session, {}) } catch { /* clear local session regardless */ }
                close()
            }}>Sign out</button>
        </header>
        {canReview && soc ? <SecurityPage role={session.role} request={request}/> :
            session.role === 'auditor' ? <><ChainExplorer token={session.token}/><EvidenceCheck token={session.token}/><ReplayPage token={session.token}/></> :
            session.role === 'admin' ? <Administration session={session} /> :
            <section className={panel}>
                <h1 className="text-xl font-bold">{session.role === 'prosumer' ? 'Household ' + session.nodeId : 'Simulated market'}</h1>
                <p className="font-mono text-slate-400">{frame ? 'Step ' + frame.step : 'Waiting for a live update'}</p>
                {own && <div className="grid gap-4 sm:grid-cols-3 text-xl">
                    <p>Generation {own.generationKW} kW</p><p>Load {own.loadKW} kW</p><p>Charge {own.socPct}%</p>
                </div>}
                {frame && frame.feeBps !== undefined && <p>Pool · {frame.energyWh} Wh · {frame.stableMinor} micro-USDC · Fee {frame.feeBps} bps</p>}
                {session.role === 'prosumer' && (pending ?
                    <button className={button} disabled={busy} onClick={check}>Check original order</button> :
                    <button className={button} disabled={busy || !own} onClick={sell}>Simulate sale of 100 Wh</button>)}
                {session.role === 'operator' && <RiskPage request={request}/>}
                {session.role === 'lab_runner' && <div className="flex flex-wrap gap-3">
                    {['cloud_cover', 'peak_demand', 'malicious_actor', 'delivery_fail', 'reset'].map(a =>
                        <button key={a} disabled={!socket || !frame} className={button} onClick={async () => {
                            try {
                                const result = await socket?.timeout(4000).emitWithAck('chaos:' + a,
                                    { commandId: crypto.randomUUID(), expectedRunId: frame?.runId })
                                setNotice(a + ' · ' + result.status)
                            } catch { setNotice('Command unconfirmed') }
                        }}>{a.replaceAll('_', ' ')}</button>)}
                </div>}
                <p role="status">{notice}</p>
                {frame && !soc && (session.role==='operator'||session.role==='prosumer') &&
                    <MarketTerminal key={frame.runId} runId={frame.runId} token={session.token} nodeId={session.nodeId??undefined}/>}
                {session.role === 'lab_runner' && <><LabPage/><ComparisonPage/></>}
            </section>}
    </div>
}

export default function AccessGate({ children }: { children: ReactNode }) {
    const [demo, setDemo] = useState(false)
    const [joining, setJoining] = useState(false)
    const [mode, setMode] = useState<'loading' | 'local' | 'protected' | 'offline'>('loading')
    const [session, setSession] = useState<Session>()
    const [error, setError] = useState('')
    useEffect(() => {
        let current = true
        api<{ authRequired: boolean, interactiveDemo?: boolean }>('/health')
            .then(data => {
                if (!current) return
                setDemo(data.interactiveDemo === true)
                setMode(data.authRequired === false ? 'local' : 'protected')
            })
            .catch(() => { if (current) setMode('offline') })
        return () => { current = false }
    }, [])
    async function joinDemo() {
        setJoining(true)
        setError('')
        try {
            setSession(await api<Session>('/auth/demo', undefined, {}))
        } catch {
            setError('Demo temporarily unavailable. Please retry in a minute.')
        } finally {
            setJoining(false)
        }
    }
    async function login(event: FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const form = event.currentTarget
        const values = new FormData(form)
        try {
            const next = await api<Session>('/auth/login', undefined, { username: values.get('username'), password: values.get('password') })
            setError('')
            setSession(next)
        } catch { setError('Sign-in failed. Only the sample is available.') }
        form.reset()
    }
    if (location.pathname==='/tour' || (mode==='protected' && demo && !session && location.pathname==='/')) {
        return <main className="h-full overflow-auto bg-slate-950 text-slate-100">
            <Suspense fallback={<p>Loading replay…</p>}>
                {location.pathname==='/tour'?<Tour/>:<Tour join={joinDemo} joining={joining} error={error} login={()=>location.assign('/replay')}/>}
            </Suspense>
        </main>
    }
    if (mode === 'local') return children
    return <main className="h-full overflow-auto bg-slate-950 text-slate-100">
        {session ? <Suspense fallback={<p role="status">Loading workspace…</p>}>
            <Workspace session={session} close={() => setSession(undefined)} />
        </Suspense> :
            <div className="mx-auto max-w-md py-16 px-5 space-y-6">
                <h1 className="text-4xl font-semibold tracking-tight">Gridium</h1>
                {mode === 'loading' ? <p>Checking gateway…</p> : mode === 'offline' ?
                    <button className={button} onClick={() => location.reload()}>Reconnect to gateway</button> :
                    <form onSubmit={login} className={panel}>
                        {demo && <section className="space-y-3 border-b border-slate-700 pb-5">
                            <h2 className="text-xl">Interactive energy market</h2>
                            <p className="text-sm text-slate-300">Join the shared synthetic Household 14. Track live power and sell 100 Wh for simulated credit. No real funds.</p>
                            <button type="button" className={button} disabled={joining} onClick={joinDemo}>
                                {joining ? 'Connecting…' : 'Try the live demo'}
                            </button>
                        </section>}
                        <h2 className="text-xl">Protected simulation</h2>
                        <label className="block">Username<input required name="username" autoComplete="username" className={field} /></label>
                        <label className="block">Password<input required type="password" name="password" autoComplete="current-password" className={field} /></label>
                        <button className={button}>Sign in</button>
                        {error && <p role="alert" className="text-amber-300">{error}</p>}
                    </form>}
                {!demo && <aside className={panel}>
                    <p className="text-xs uppercase tracking-widest text-sky-300">Read-only sample</p>
                    <p>{fixture.nodes.length} simulated households · {fixture.energyWh} Wh in reserve</p>
                    <p className="text-slate-400">Static example. No live account data.</p>
                </aside>}
            </div>}
    </main>
}
