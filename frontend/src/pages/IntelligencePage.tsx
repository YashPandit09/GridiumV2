/**
 * @module IntelligencePage — DDPG Policy Status & Held-Out Comparison (Phase 5)
 */
import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import {
    BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Legend,
} from 'recharts'
import { useGridStore } from '../store/useGridStore'
import PageInfo from '../components/ui/PageInfo'

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : window.location.origin)

interface PolicyStatus {
    step: number
    runId: string
    loadedModel: string | null
    drift?: { state: string, flags: string[], sustained?: string[] }
    outcome?: {
        price: number, reward: number, physicalUnservedKwh: number, physicalSpillKwh: number,
        unmetAfterMarketKwh: number, spillAfterMarketKwh: number, fillsExecuted: number,
        priceVolatilityPenalty: number, wastePenalty: number, gridBalance: number
    }
    policyMode: string
    modelVersion: string
    fallbackReason: string | null
    featureOrder: string[]
    actionUnits: string
    feeRangeBps: [number, number]
    baselineFeeBps: number
    latencyBudgetMs: number
    onlineLearningEnabled: boolean
    authority: string
    fallbackCount: number
    lastFeeBps: number
    lastInputs: Record<string, number | null>
    lastDecision: {
        mode: string
        reason: string | null
        feeFraction: number
        feePct: number
        feeBps: number
        observationAgeMs: number
        latencyMs: number
        clippedFeatures: string[]
    } | null
}

interface PolicyRow {
    fallbackCount: number
    policyMode: string
    modelVersion: string
    fallbackReason: string | null
    meanTotalReward: number
    meanUnmetAfterMarketKwh: number
    meanSpillAfterMarketKwh: number
    meanPriceVolatilityPenalty: number
    meanFeeBps: number
    totalFillsExecuted: number
}

interface ComparisonArtifact {
    source: string
    heldOutSeeds: number[]
    flexibleFraction: number
    explorationDisabled: boolean
    updatesDisabled: boolean
    constraints: {
        feeRangeBps: [number, number]
        authority: string
        note: string
    }
    policies: Record<string, PolicyRow>
}

const LABELS: Record<string, string> = {
    fixed_134bps: 'Fixed 134 bps',
    rule_based: 'Rule-based',
    ddpg: 'DDPG',
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return (
        <div className={`rounded-2xl border p-5 ${className}`} style={{ background: '#171A21', borderColor: '#2A2E39' }}>
            {children}
        </div>
    )
}

export default function IntelligencePage() {
    const { source, fresh, tick } = useGridStore()
    const [status, setStatus] = useState<PolicyStatus | null>(null)
    const [statusError, setStatusError] = useState<string | null>(null)
    const [comparison, setComparison] = useState<ComparisonArtifact | null>(null)
    const [comparisonError, setComparisonError] = useState<string | null>(null)

    useEffect(() => {
        if (source !== 'engine') return
        let cancelled = false
        fetch(`${GATEWAY_URL}/policy-status`)
            .then(async res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                return res.json() as Promise<PolicyStatus>
            })
            .then(data => {
                if (!cancelled) {
                    setStatus(data)
                    setStatusError(null)
                }
            })
            .catch(() => {
                if (!cancelled) setStatusError('Policy status endpoint offline.')
            })
        return () => { cancelled = true }
    }, [source, tick?.runId, tick?.step, fresh])

    useEffect(() => {
        if (source !== 'engine') return
        let cancelled = false
        fetch(`${GATEWAY_URL}/policy-comparison`)
            .then(async res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                return res.json() as Promise<ComparisonArtifact>
            })
            .then(data => {
                if (!cancelled) {
                    setComparison(data)
                    setComparisonError(null)
                }
            })
            .catch(() => {
                if (!cancelled) setComparisonError('Policy comparison artifact unavailable.')
            })
        return () => { cancelled = true }
    }, [source])

    const visibleStatus = source === 'engine' && fresh && !statusError && status?.runId === tick?.runId ? status : null
    const outcome = visibleStatus?.outcome
    const visibleStatusError = source !== 'engine' ? 'Live policy status unavailable in mock/replay mode.' : !fresh ? 'Stale feed · live decision unavailable' : statusError
    const visibleComparison = source === 'engine' ? comparison : null
    const visibleComparisonError = source !== 'engine' ? 'Comparison artifact unavailable in mock/replay mode.' : comparisonError

    const rows = visibleComparison
        ? Object.entries(visibleComparison.policies).map(([key, val]) => ({
            key,
            name: LABELS[key] || key,
            ...val,
        }))
        : []

    const feeBps = visibleStatus?.lastFeeBps
    const feeFraction = feeBps ? (feeBps / 10000).toFixed(4) : '—'
    const feePct = feeBps ? (feeBps / 100).toFixed(2) : '—'
    const isFallback = visibleStatus?.policyMode === 'fallback_baseline'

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
                        <h1 className="text-xl font-bold tracking-tight" style={{ color: '#EAE7DF' }}>Policy Intelligence</h1>
                        <p className="text-[11px] mt-0.5 uppercase tracking-widest" style={{ color: '#5D7896' }}>
                            Fee controller status · Held-out 3-policy comparison · Recommend-only
                        </p>
                    </div>
                    <PageInfo
                        title="DDPG Policy & Controls"
                        description={[
                            'Displays the active approved model bundle or explicit baseline fallback (134 bps / 1.34% / 0.0134).',
                            'The fee policy recommends a scalar fee only. It cannot authorize orders, change permissions or override holds.',
                        ]}
                    />
                </div>
                <span
                    data-testid="policy-mode-badge"
                    className={`rounded-full px-3 py-1 text-xs font-semibold border ${
                        !visibleStatus
                            ? 'border-slate-700 text-slate-400 bg-slate-900'
                            : isFallback
                                ? 'border-amber-500/40 text-amber-300 bg-amber-500/10'
                                : 'border-emerald-500/40 text-emerald-300 bg-emerald-500/10'
                    }`}
                >
                    {!visibleStatus ? 'Unavailable' : visibleStatus.policyMode === 'online' ? 'Experimental online' : isFallback ? `Fallback · ${visibleStatus.modelVersion}` : `Approved · ${visibleStatus.modelVersion}`}
                </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <Card>
                    <p className="text-[11px] font-semibold uppercase tracking-widest mb-3" style={{ color: '#5D7896' }}>Active Controller</p>
                    {visibleStatusError ? (
                        <p className="text-xs text-amber-300">{visibleStatusError}</p>
                    ) : !visibleStatus ? (
                        <p className="text-xs text-slate-400">Waiting for policy status…</p>
                    ) : (
                        <div className="space-y-2 text-xs font-mono">
                            <div className="flex justify-between"><span className="text-slate-400">Mode</span><span className="text-slate-100">{visibleStatus.policyMode}</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Model ID</span><span className="text-sky-300">{visibleStatus.modelVersion}</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Fallback reason</span><span className={visibleStatus.fallbackReason ? 'text-amber-300' : 'text-emerald-400'}>{visibleStatus.fallbackReason ?? 'none'}</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Online learning</span><span className="text-slate-200">{visibleStatus.onlineLearningEnabled ? 'enabled (exp)' : 'disabled (frozen)'}</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Latency budget</span><span className="text-slate-200">{visibleStatus.latencyBudgetMs} ms</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Authority</span><span className="text-slate-200">{visibleStatus.authority}</span></div>
                            <div className="flex justify-between"><span className="text-slate-400">Fallbacks logged</span><span className="text-slate-200">{visibleStatus.fallbackCount}</span></div>
                        </div>
                    )}
                </Card>

                <Card>
                    <p className="text-[11px] font-semibold uppercase tracking-widest mb-3" style={{ color: '#5D7896' }}>Selected Fee & Constraints</p>
                    <div className="grid grid-cols-3 gap-2 mb-4">
                        <div className="rounded-xl p-2.5 bg-slate-900/70 border border-slate-800">
                            <p className="text-[9px] uppercase text-slate-500">Fraction</p>
                            <p data-testid="policy-fee-fraction" className="text-sm font-bold font-mono text-sky-300">{feeFraction}</p>
                        </div>
                        <div className="rounded-xl p-2.5 bg-slate-900/70 border border-slate-800">
                            <p className="text-[9px] uppercase text-slate-500">Display %</p>
                            <p className="text-sm font-bold font-mono text-emerald-300">{feePct}%</p>
                        </div>
                        <div className="rounded-xl p-2.5 bg-slate-900/70 border border-slate-800">
                            <p className="text-[9px] uppercase text-slate-500">Settlement</p>
                            <p className="text-sm font-bold font-mono text-amber-300">{feeBps ?? '—'} bps</p>
                        </div>
                    </div>
                    <p className="text-[11px] text-slate-400">
                        Bounds: <span className="font-mono text-slate-200">10–500 bps</span> (<span className="font-mono text-slate-200">0.001–0.05</span> fraction).
                        Last inference latency: <span className="font-mono text-slate-200">{visibleStatus?.lastDecision?.latencyMs ?? '—'} ms</span>.
                    </p>
                    <p className="text-[10px] text-slate-500 mt-2">
                        Observed inputs and bounds are shown directly; no post-hoc model reasoning is fabricated.
                    </p>
                </Card>

                <Card>
                    <p className="text-[11px] font-semibold uppercase tracking-widest mb-3" style={{ color: '#5D7896' }}>7-Dim Observed Inputs</p>
                    {!visibleStatus?.lastInputs ? (
                        <p className="text-xs text-slate-400">Waiting for live observation vector…</p>
                    ) : (
                        <div className="space-y-1.5 text-[11px] font-mono">
                            {Object.entries(visibleStatus.lastInputs).map(([k, v]) => (
                                <div key={k} className="flex justify-between">
                                    <span className="text-slate-400">{k}</span>
                                    <span className="text-slate-100">{v === null ? 'invalid' : v.toFixed(4)}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </Card>
            </div>

            {visibleStatus && outcome && (
                <Card>
                    <div className="text-sm font-semibold text-slate-100">Step {visibleStatus.step} · Decision and outcome</div>
                    <div className="mt-2 space-y-1 text-xs text-slate-300" data-testid="policy-outcome">
                        <p>Loaded actor · {visibleStatus.loadedModel ?? 'none'} · Observation age {visibleStatus.lastDecision?.observationAgeMs} ms · Budget {visibleStatus.latencyBudgetMs} ms</p>
                        <p>Reward {outcome.reward} · Balance score {outcome.gridBalance} · Waste penalty {outcome.wastePenalty} · Volatility penalty {outcome.priceVolatilityPenalty}</p>
                        <p>Measured unmet {outcome.physicalUnservedKwh.toFixed(3)} kWh · Spill {outcome.physicalSpillKwh.toFixed(3)} kWh</p>
                        <p>{outcome.fillsExecuted} fills · {outcome.price} USDC/kWh · Estimated unmet {outcome.unmetAfterMarketKwh} kWh and spill {outcome.spillAfterMarketKwh} kWh if delivered</p>
                        <p>At bounds · {visibleStatus.lastDecision?.clippedFeatures.join(', ') || 'none'} · Drift · {visibleStatus.drift?.state} {visibleStatus.drift?.flags.join(', ')}</p>
                    </div>
                </Card>
            )}

            <Card>
                <div className="flex items-center justify-between mb-4">
                    <div>
                        <p className="text-sm font-bold text-slate-100">Held-Out Policy Comparison</p>
                        <p className="text-[11px] text-slate-400">
                            {visibleComparison
                                ? `Source: ${visibleComparison.source} · Seeds: ${visibleComparison.heldOutSeeds.join(', ')} · Exploration & updates disabled · ${visibleComparison.constraints.note}`
                                : 'Aligned exogenous evaluation across Fixed 134 bps, Rule-based, and DDPG.'}
                        </p>
                    </div>
                </div>
                {visibleComparisonError ? (
                    <p className="text-xs text-amber-300">{visibleComparisonError}</p>
                ) : rows.length === 0 ? (
                    <p className="text-xs text-slate-400">Loading comparison artifact…</p>
                ) : (
                    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
                        <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs font-mono">
                                <thead>
                                    <tr className="border-b border-slate-800 text-slate-400">
                                        <th className="py-2 pr-3">Policy</th>
                                        <th className="py-2 pr-3">Mode</th>
                                        <th className="py-2 pr-3">Reward</th>
                                        <th className="py-2 pr-3">Est. unmet kWh</th>
                                        <th className="py-2 pr-3">Est. spill kWh</th>
                                        <th className="py-2 pr-3">Avg Fee</th>
                                        <th className="py-2">Fills</th>
                                        <th>Fallbacks</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {rows.map(row => (
                                        <tr key={row.key} className="border-b border-slate-800/60 text-slate-200">
                                            <td className="py-2 pr-3 font-sans font-semibold">{row.name}</td>
                                            <td className="py-2 pr-3 text-slate-400">{row.policyMode}</td>
                                            <td className="py-2 pr-3 text-emerald-300">{row.meanTotalReward.toFixed(2)}</td>
                                            <td className="py-2 pr-3">{row.meanUnmetAfterMarketKwh.toFixed(2)}</td>
                                            <td className="py-2 pr-3">{row.meanSpillAfterMarketKwh.toFixed(2)}</td>
                                            <td className="py-2 pr-3 text-sky-300">{row.meanFeeBps.toFixed(1)} bps</td>
                                            <td className="py-2">{row.totalFillsExecuted}</td>
                                            <td>{row.fallbackCount}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <div className="h-56">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={rows}>
                                    <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" vertical={false} />
                                    <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                                    <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} />
                                    <Tooltip contentStyle={{ background: '#1E2531', border: '1px solid #2A2E39', fontSize: 11 }} />
                                    <Legend wrapperStyle={{ fontSize: 11 }} />
                                    <Bar dataKey="meanTotalReward" name="Mean Reward" fill="#10B981" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                                    <Bar dataKey="meanUnmetAfterMarketKwh" name="Unmet kWh" fill="#F59E0B" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                                    <Bar dataKey="meanSpillAfterMarketKwh" name="Spill kWh" fill="#38BDF8" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                )}
            </Card>
        </motion.div>
    )
}
