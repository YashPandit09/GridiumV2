
import { NavLink } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useGridStore, type Source } from '../../store/useGridStore'
import { useSocketEmit } from '../../providers/SocketContext'

const ROUTES = [
    { to: '/overview', label: 'Overview' },
    { to: '/amm', label: 'AMM Floor' },
    { to: '/node/1', label: 'Prosumer' },
    { to: '/zk-terminal', label: 'ZK Terminal' },
    { to: '/about', label: 'About' },
]

const CHAOS_BTNS = [
    { label: 'Cloud Cover', desc: 'Solar −40%', event: 'chaos:cloud_cover' },
    { label: 'Peak Demand', desc: 'Load +60%', event: 'chaos:peak_demand' },
    { label: 'Bad Actor', desc: 'Fraud inject', event: 'chaos:malicious_actor' },
    { label: 'Trade Fail', desc: 'Simulated penalty', event: 'chaos:delivery_fail' },
    { label: 'Reset', desc: 'Clear all modifiers', event: 'chaos:reset' },
]

export default function TopNavbar() {
    const { connected, source, fresh, tick, fault, gap, pending, selectSource, command, lastTickAt } = useGridStore()
    const [now, setNow] = useState(Date.now)
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 250)
        return () => clearInterval(timer)
    }, [])
    const status = source === 'mock' ? 'Mock' : source === 'replay' ? 'Replay' : fresh ? 'Live' : tick ? 'Stale' : 'Waiting'
    const age = Math.max(0, now - lastTickAt) / 1000
    const skew = tick?.receivedAt && Math.abs(Date.parse(tick.receivedAt) - tick.timestamp) > 5000
    const emit = useSocketEmit()
    const [open, setOpen] = useState(false)

    const toggleChaos = () => setOpen(v => !v)

    return (
        <><header className="relative z-40 shrink-0 h-18 flex items-center justify-between px-6 border-b border-slate-800 bg-slate-950/80 backdrop-blur">
            <div className="flex items-center gap-3">
                <img src="/logo.png" alt="Gridium" className="w-8 h-8 rounded-lg object-cover" />
                <div className="leading-tight">
                    <p className="text-[13px] font-semibold text-slate-100 tracking-tight">
                        Gridium
                    </p>
                    <p className="text-[10px] text-slate-500 uppercase tracking-[0.2em]">
                        Experimental lab
                    </p>
                </div>
            </div>

            <nav className="flex items-center gap-6 text-xs font-medium h-full">
                {ROUTES.map(route => (
                    <NavLink
                        key={route.to}
                        to={route.to}
                        className={({ isActive }) =>
                            [
                                'transition-colors',
                                'tracking-wide',
                                'uppercase',
                                'text-[13px]',
                                isActive ? 'text-slate-100' : 'text-slate-500 hover:text-slate-200',
                            ].join(' ')
                        }
                    >
                        {route.label}
                    </NavLink>
                ))}
            </nav>

            <div className="flex items-center gap-4">
                <select aria-label="Data source" value={source} onChange={e => selectSource(e.target.value as Source)}
                    className="text-xs px-3 py-2 rounded-lg border border-slate-700 bg-slate-900 text-slate-200">
                    <option value="engine">Engine</option>
                    <option value="mock">Mock</option>
                    <option value="replay">Replay</option>
                </select>
                <div className="relative">
                    <button
                        type="button"
                        onClick={toggleChaos}
                        className="flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-[13px] font-medium text-slate-300 hover:border-slate-500 hover:bg-slate-900 focus:outline-none"
                    >
                        <span className="text-amber-300">⚡</span>
                        <span>Admin</span>
                    </button>

                    <AnimatePresence>
                        {open && (
                            <motion.div
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: 8 }}
                                transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                                className="absolute right-0 mt-2 w-56 rounded-xl border border-slate-800 bg-slate-950/95 backdrop-blur shadow-xl overflow-hidden z-30"
                            >
                                <div className="px-3 pt-3 pb-2 border-b border-slate-800">
                                    <p className="text-[13px] font-semibold tracking-wide text-slate-300 uppercase">
                                        Chaos Engine
                                    </p>
                                    <p className="text-[10px] text-slate-500 mt-0.5">
                                        Demo-only stress scenarios
                                    </p>
                                </div>
                                <div className="py-1">
                                    {CHAOS_BTNS.map(btn => (
                                        <button
                                            key={btn.event}
                                            type="button"
                                            disabled={!fresh || pending || tick?.runId === "legacy"}
                                            onClick={() => emit(btn.event)}
                                            className="w-full text-left px-3 py-1.5 text-[13px] hover:bg-slate-900 disabled:opacity-40 flex flex-col"
                                        >
                                            <span className="text-slate-100 font-medium">
                                                {btn.label}
                                            </span>
                                            <span className="text-[10px] text-slate-500">
                                                {btn.desc}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </header>
        <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 px-6 py-2 bg-slate-900/80 border-b border-slate-800 text-xs text-slate-400">
            <strong data-testid="feed" className={fresh ? 'text-emerald-400' : 'text-amber-300'}>● {status}</strong>
            <span>Gateway {source !== 'engine' ? 'off' : connected ? 'connected' : 'disconnected'}</span>
            {tick && <>
                <span className="font-mono text-slate-200" title={tick.eventId} data-testid="identity">Episode {tick.episode} · Step {tick.step}</span>
                <span>Sim {tick.simTime.slice(11,16)} UTC · 30 min</span>
                <span>Policy {tick.policyMode}</span>
                {source === 'engine' && <span title={tick.observedAt}>Received {age.toFixed(1)}s ago</span>}
            </>}
            {skew && <span className="text-amber-300">Check engine clock</span>}
            <span className="text-amber-300">{fault} {gap}</span>
            <span role="status" className="ml-auto text-sky-300">{command}</span>
        </div></>
    )
}
