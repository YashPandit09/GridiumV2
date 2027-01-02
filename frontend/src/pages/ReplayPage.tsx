/**
 * @module ReplayPage — Durable Event History, Replay Scrubber & Redacted Exports (Phase 6)
 */
import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { useGridStore } from '../store/useGridStore'
import MarketTerminal from '../components/MarketTerminal'
import PageInfo from '../components/ui/PageInfo'

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : window.location.origin)

interface RunSummary {
    runId: string
    seed: number | null
    revision: string
    mode: string
    startedAt: string
    tickCount: number
    eventCount: number
    fillCount: number
}

interface ReplayTick {
    step: number
    episode: number
    episodeStep: number
    observedAt: string
    source: string
    energyWh: number
    stableMinor: number
    feeBps: number
}

interface HistoryEvent {
    eventId: string
    sequence: number
    step: number
    observedAt: string
    actor: string
    source: string
    type: string
    outcome: string
    reason: string | null
}

interface Gap {
    from: number
    to: number
}

interface ReplayBundle {
    run: RunSummary
    ticks: ReplayTick[]
    events: HistoryEvent[]
    stepGaps: Gap[]
    sequenceGaps: Gap[]
    reconstructed: {
        tickCount: number
        eventCount: number
        lastSequence: number
        fillCount: number
        finalEnergyWh: number | null
        finalStableMinor: number | null
        finalFeeBps: number | null
    }
}

const PAGE_SIZE = 50

async function checkedJson(response: Response) {
    if (!response.ok) throw new Error('History unavailable')
    return response.json()
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return (
        <div className={`rounded-2xl border p-5 ${className}`} style={{ background: '#171A21', borderColor: '#2A2E39' }}>
            {children}
        </div>
    )
}

export default function ReplayPage({ token }: { token?: string }) {
    const selected = useGridStore(s => s.source)
    const source = token ? 'engine' : selected
    return <RunHistory key={token || source} source={source} token={token} />
}

function RunHistory({ source, token }: { source: string, token?: string }) {
    const [exportError, setExportError] = useState(false)

    async function download(format: string) {
        try {
            const res = await fetch(GATEWAY_URL + '/history/export?runId=' + encodeURIComponent(selectedRun) + '&format=' + format,
                { headers: token ? { Authorization: 'Bearer ' + token } : {} })
            if (!res.ok) throw new Error()
            const link = document.createElement('a')
            link.href = URL.createObjectURL(await res.blob())
            link.download = 'gridium-' + selectedRun + '-redacted.' + format
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 1000)
            setExportError(false)
        } catch { setExportError(true) }
    }
    const [storageState, setStorageState] = useState<'loading' | 'ready' | 'unconfigured' | 'offline'>('loading')
    const [runs, setRuns] = useState<RunSummary[]>([])
    const [selectedRun, setSelectedRun] = useState<string>('')
    const [sourceFilter, setSourceFilter] = useState<string>('all')
    const [replay, setReplay] = useState<ReplayBundle | null>(null)
    const [failed, setFailed] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const [page, setPage] = useState(0)
    const [cursorIdx, setCursorIdx] = useState(0)
    const [playing, setPlaying] = useState(false)
    const [speed, setSpeed] = useState(1)

    useEffect(() => {
        if (source !== 'engine') return
        let cancelled = false
        fetch(`${GATEWAY_URL}/storage-status`, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
            .then(checkedJson)
            .then(data => {
                if (cancelled) return
                if (!data.configured) {
                    setStorageState('unconfigured')
                } else if (!data.healthy) {
                    setStorageState('offline')
                } else {
                    return fetch(`${GATEWAY_URL}/history/runs`, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
                        .then(checkedJson)
                        .then(d => {
                            if (cancelled) return
                            if (!Array.isArray(d.runs)) throw new Error('Missing run list')
                            setStorageState('ready')
                            const list = d.runs
                            setRuns(list)
                            if (list.length > 0) setSelectedRun(prev => prev || list[0].runId)
                        })
                }
            })
            .catch(() => { if (!cancelled) setStorageState('offline') })
        return () => { cancelled = true }
    }, [source, token])

    useEffect(() => {
        if (source !== 'engine' || storageState !== 'ready' || !selectedRun) return
        let cancelled = false
        fetch(`${GATEWAY_URL}/history/replay/${encodeURIComponent(selectedRun)}`, { headers: token ? { Authorization: 'Bearer ' + token } : {} })
            .then(checkedJson)
            .then((data: ReplayBundle | null) => {
                if (cancelled) return
                if (data?.run?.runId !== selectedRun || !Array.isArray(data.ticks) || !Array.isArray(data.events)) {
                    throw new Error('Invalid replay')
                }
                setReplay(data)
                setCursorIdx(0)
                setPlaying(false)
            })
            .catch(() => { if (!cancelled) setFailed(true) })
        return () => { cancelled = true }
    }, [source, storageState, selectedRun, token, attempt])

    useEffect(() => {
        if (!playing || !replay || replay.ticks.length === 0) return
        const id = setInterval(() => {
            setCursorIdx(prev => {
                if (prev + 1 >= replay.ticks.length) {
                    setPlaying(false)
                    return prev
                }
                return prev + 1
            })
        }, Math.max(120, Math.round(500 / speed)))
        return () => clearInterval(id)
    }, [playing, replay, speed])

    const visibleState = source !== 'engine' ? 'mock' : storageState
    const ticks = replay?.ticks ?? []
    const currentTick = ticks[Math.min(cursorIdx, Math.max(0, ticks.length - 1))] ?? null
    const filteredEvents = (replay?.events ?? []).filter(e => sourceFilter === 'all' || e.source === sourceFilter)
    const allGaps = [
        ...(replay?.stepGaps ?? []).map(g => `steps ${g.from}–${g.to}`),
        ...(replay?.sequenceGaps ?? []).map(g => `events ${g.from}–${g.to}`),
    ]

    return (
        <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35 }}
            className="min-h-full flex flex-col gap-5 p-5"
            style={{ background: '#0F1115' }}
        >
            <div className="flex items-start justify-between">
                <div className="flex items-start gap-2">
                    <div>
                        <h1 className="text-xl font-bold tracking-tight" style={{ color: '#EAE7DF' }}>Run Replay & History</h1>
                        <p className="text-[11px] mt-0.5 uppercase tracking-widest" style={{ color: '#5D7896' }}>
                            PostgreSQL event store · Cursor pagination · Redacted JSON/CSV exports
                        </p>
                    </div>
                    <PageInfo
                        title="Replay Without Re-executing Trades"
                        description={[
                            'Reconstructs past runs from PostgreSQL ticks, events, orders, and fills without resubmitting financial actions.',
                            'Missing sequences or steps render an explicit gap marker. Exports exclude secrets and raw private readings.',
                        ]}
                    />
                </div>
                <span
                    data-testid="storage-badge"
                    className={`rounded-full px-3 py-1 text-xs font-semibold border ${
                        visibleState === 'ready'
                            ? 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                            : 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                    }`}
                >
                    {visibleState === 'ready' ? 'PostgreSQL Connected' : visibleState === 'mock' ? 'Unavailable in Mock/Replay' : visibleState === 'unconfigured' ? 'Storage Unconfigured' : visibleState === 'loading' ? 'Checking Storage…' : 'Storage Offline · Hold'}
                </span>
            </div>

            {visibleState !== 'ready' ? (
                <Card>
                    <p className="text-sm text-amber-300 font-semibold">Event storage unavailable</p>
                    <p className="text-xs text-slate-400 mt-1">
                        {visibleState === 'mock'
                            ? 'Switch Data source to Engine with DATABASE_URL configured to inspect stored PostgreSQL runs.'
                            : 'Configure DATABASE_URL with PostgreSQL (migration 001_core.sql) to enable durable history, replay, and redacted exports. New settlement requests are held when storage drops.'}
                    </p>
                </Card>
            ) : (
                <>
                    <Card>
                        <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="flex flex-wrap items-center gap-3">
                                <select aria-label="Select run" value={selectedRun} onChange={e => {
                                    setPlaying(false)
                                    setReplay(null)
                                    setFailed(false)
                                    setExportError(false)
                                    setSourceFilter('all')
                                    setPage(0)
                                    setSelectedRun(e.target.value)
                                }}
                                    className="text-xs px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 text-slate-200 font-mono">
                                    {runs.length === 0 && <option value="">No recorded runs</option>}
                                    {runs.map(r => (
                                        <option key={r.runId} value={r.runId}>
                                            {r.runId.slice(0, 12)} · {r.tickCount} ticks · {r.fillCount} fills
                                        </option>
                                    ))}
                                </select>
                                <button type="button" onClick={() => setPlaying(p => !p)} disabled={ticks.length === 0}
                                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white disabled:opacity-40">
                                    {playing ? 'Pause' : 'Play'}
                                </button>
                                <select aria-label="Replay speed" value={speed} onChange={e => setSpeed(Number(e.target.value))}
                                    className="text-xs px-2 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-slate-200">
                                    <option value={0.5}>0.5×</option>
                                    <option value={1}>1×</option>
                                    <option value={2}>2×</option>
                                    <option value={4}>4×</option>
                                </select>
                                <select aria-label="Source filter" value={sourceFilter} onChange={e => { setPage(0); setSourceFilter(e.target.value) }}
                                    className="text-xs px-2 py-1.5 rounded-lg border border-slate-700 bg-slate-900 text-slate-200">
                                    <option value="all">All sources</option>
                                    <option value="engine">engine</option>
                                    <option value="market">market</option>
                                    <option value="operator">operator</option>
                                    <option value="gateway">gateway</option>
                                    <option value="device">device</option>
                                </select>
                            </div>
                            {exportError && <p role="alert">Export unavailable</p>}
                            {selectedRun && !replay && (failed ? (
                                <p role="alert" className="text-sm text-amber-300">
                                    Could not load this run.{' '}
                                    <button className="underline" onClick={() => { setFailed(false); setAttempt(n => n + 1) }}>Retry replay</button>
                                </p>
                            ) : <p role="status">Loading replay…</p>)}
                            {replay && (
                                <div className="flex gap-2">
                                    <button onClick={() => download('json')}
                                        className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-700 text-sky-300 bg-slate-900">
                                        Export JSON (redacted)
                                    </button>
                                    <button onClick={() => download('csv')}
                                        className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-700 text-emerald-300 bg-slate-900">
                                        Export CSV (redacted)
                                    </button>
                                </div>
                            )}
                        </div>

                        {allGaps.length > 0 && (
                            <p data-testid="replay-gap-banner" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                                Incomplete history detected — missing {allGaps.join(', ')}.
                            </p>
                        )}

                        {ticks.length > 0 && (
                            <div className="mt-4">
                                <input type="range" aria-label="Replay step scrubber" min={0} max={ticks.length - 1}
                                    value={Math.min(cursorIdx, ticks.length - 1)}
                                    onChange={e => { setPlaying(false); setCursorIdx(Number(e.target.value)) }}
                                    className="w-full accent-blue-500" />
                                {currentTick && (
                                    <div className="mt-2 flex flex-wrap gap-6 text-xs font-mono text-slate-300">
                                        <span>Step <strong className="text-slate-100">{currentTick.step}</strong></span>
                                        <span>Episode <strong className="text-slate-100">{currentTick.episode}.{currentTick.episodeStep}</strong></span>
                                        <span>Energy <strong className="text-sky-300">{(currentTick.energyWh / 1000).toFixed(3)} kWh</strong></span>
                                        <span>Stable <strong className="text-emerald-300">{(currentTick.stableMinor / 1e6).toFixed(2)} USDC</strong></span>
                                        <span>Fee <strong className="text-amber-300">{currentTick.feeBps} bps</strong></span>
                                    </div>
                                )}
                            </div>
                        )}
                    </Card>

                    {currentTick && replay?.run.runId===selectedRun &&
                        <MarketTerminal key={selectedRun+':'+currentTick.step} runId={selectedRun} step={currentTick.step} token={token}/>}
                    {replay && <Card>
                        <p className="text-sm font-bold text-slate-100 mb-3">Ordered Operational Events ({filteredEvents.length})</p>
                        {filteredEvents.length > PAGE_SIZE && (
                            <nav aria-label="Event pages" className="flex items-center gap-4 mb-3 text-sm text-sky-300">
                                <button disabled={!page} className="disabled:opacity-40" onClick={() => setPage(page - 1)}>Previous events</button>
                                <span>Page {page + 1} of {Math.ceil(filteredEvents.length / PAGE_SIZE)}</span>
                                <button disabled={(page + 1) * PAGE_SIZE >= filteredEvents.length} className="disabled:opacity-40" onClick={() => setPage(page + 1)}>Next events</button>
                            </nav>
                        )}
                        <div key={sourceFilter + page} className="max-h-96 overflow-y-auto">
                            <table className="w-full text-left text-xs font-mono">
                                <thead>
                                    <tr className="border-b border-slate-800 text-slate-400">
                                        <th className="py-2 pr-3">Seq</th>
                                        <th className="py-2 pr-3">Step</th>
                                        <th className="py-2 pr-3">Source</th>
                                        <th className="py-2 pr-3">Type</th>
                                        <th className="py-2 pr-3">Outcome</th>
                                        <th className="py-2 pr-3">Actor</th>
                                        <th className="py-2">Event ID</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredEvents.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(ev => (
                                        <tr key={ev.eventId} className="border-b border-slate-800/60 text-slate-200">
                                            <td className="py-1.5 pr-3">{ev.sequence}</td>
                                            <td className="py-1.5 pr-3">{ev.step}</td>
                                            <td className="py-1.5 pr-3 text-sky-300">{ev.source}</td>
                                            <td className="py-1.5 pr-3">{ev.type}</td>
                                            <td className="py-1.5 pr-3 text-emerald-300">{ev.outcome}</td>
                                            <td className="py-1.5 pr-3 text-slate-400">{ev.actor}</td>
                                            <td className="py-1.5 text-slate-500 truncate max-w-xs">{ev.eventId}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Card>}
                </>
            )}
        </motion.div>
    )
}
