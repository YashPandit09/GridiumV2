/**
 * @module AmmPage — AMM Trading Floor (Phase 4: Simulated Local Ledger)
 */
import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import {
    AreaChart, Area, XAxis, YAxis, Tooltip,
    ResponsiveContainer, ReferenceLine, CartesianGrid,
} from 'recharts'
import { useGridStore } from '../store/useGridStore'
import { useGridiumAMM } from '../hooks/useGridiumAMM'
import SwapFeeChart from '../components/charts/SwapFeeChart'
import PageInfo from '../components/ui/PageInfo'
import { ENERGY_SCALE, STABLE_SCALE, quoteSwapInt } from '../../../shared/market.mjs'

const GATEWAY_URL = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : window.location.origin)

const fadeUp = {
    initial: { opacity: 0, y: 14 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.4, ease: [0.23, 1, 0.32, 1] as const },
}

function DarkCard({ children, className = '', style }: { children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
    return (
        <div className={`rounded-2xl border ${className}`} style={{ background: '#171A21', borderColor: '#2A2E39', ...style }}>
            {children}
        </div>
    )
}

function buildCurveData(x: number, y: number) {
    if (x <= 0) return []
    const k = x * y
    const pts = []
    for (let xi = x * 0.2; xi <= x * 2.5; xi += x * 0.05)
        pts.push({ x: +xi.toFixed(1), y: +(k / xi).toFixed(2) })
    return pts
}

const CurveTooltip = ({ active, payload, label }:
    { active?: boolean; payload?: { value: number }[]; label?: number }) => {
    if (!active || !payload?.length) return null
    return (
        <div className="rounded-xl px-3 py-2 text-[11px]" style={{ background: '#1E2531', border: '1px solid #2A2E39' }}>
            <p style={{ color: '#5D7896' }}>x = <span className="font-bold" style={{ color: '#EAE7DF' }}>{label} kWh</span></p>
            <p style={{ color: '#5D7896' }}>y = <span className="font-bold" style={{ color: '#4DA3FF' }}>{payload[0]?.value} USDC</span></p>
        </div>
    )
}

interface LedgerOrder {
    commandId: string
    side: 'stable_to_energy' | 'energy_to_stable'
    status: string
    amountIn: number
    amountOut?: number
    feeBps: number
    reason?: string
    deliveryId?: string
    step: number
}

const pendingKey = 'gridium.pendingSwap.v1'
type Submission = Pick<LedgerOrder, 'commandId' | 'side' | 'amountIn' | 'step'> & {
    expectedRunId: string, minAmountOut: number, quoteId: string, nodeId: number
}

async function request(path: string, body?: object) {
    const resp = await fetch(GATEWAY_URL + path, {
        signal: AbortSignal.timeout(3500),
        cache: 'no-store',
        ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const json = await resp.json()
    return { code: resp.status, data: json.detail ?? json }
}

const CH = { line: '#2563EB', grid: 'rgba(255,255,255,0.04)', tick: '#5D7896', ref: '#4DA3FF' }

function parseScaledInt(raw: string, scale: bigint): bigint | null {
    const cleaned = raw.trim()
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null
    const [whole, frac = ''] = cleaned.split('.')
    const digits = scale === STABLE_SCALE ? 6 : 3
    if (frac.length > digits) return null
    const padded = (frac + '0'.repeat(digits)).slice(0, digits)
    const val = BigInt(whole) * scale + BigInt(padded)
    return val > 0n ? val : null
}

function formatScaled(value: bigint | number, scale: bigint, decimals: number): string {
    const big = typeof value === 'bigint' ? value : BigInt(Math.round(value))
    const whole = big / scale
    const rem = (big % scale).toString().padStart(Number(scale === STABLE_SCALE ? 6n : 3n), '0')
    return `${whole.toString()}.${rem.slice(0, decimals)}`
}

export default function AmmPage() {
    const { energyReserve, stableReserve, price, swapFee, tick, source, fresh } = useGridStore()
    const { reserves, fetchReserves, executeZkSwap } = useGridiumAMM()
    const [activeTab, setActiveTab] = useState<'chart' | 'execute'>('chart')
    const [side, setSide] = useState<'stable_to_energy' | 'energy_to_stable'>('stable_to_energy')
    const [payAmount, setPayAmount] = useState('10')
    const [slippageBps, setSlippageBps] = useState(100)
    const [pending, setPending] = useState<Submission | null>(() => JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null'))
    const [ack, setAck] = useState(false)
    const [wallet, setWallet] = useState<{ energyWh: number, stableMinor: number } | null>(null)
    const [executing, setExecuting] = useState(false)
    const [swapResult, setSwapResult] = useState<{ ok: boolean; text: string } | null>(null)
    const [ledger, setLedger] = useState<LedgerOrder[]>([])
    const [ledgerError, setLedgerError] = useState<string | null>(null)

    const [zkSolar, setZkSolar] = useState('10')
    const [zkLoad, setZkLoad] = useState('5')
    const [zkStable, setZkStable] = useState('20')
    const [zkExecuting, setZkExecuting] = useState(false)
    const [zkError, setZkError] = useState<string | null>(null)

    const energyReserveWh = tick?.energyWh ?? Math.round(energyReserve * 1000)
    const stableReserveMinor = tick?.stableMinor ?? Math.round(stableReserve * 1_000_000)
    const feeBps = Math.max(10, Math.min(500, Math.round(tick?.feeBps ?? swapFee * 100)))

    const inScale = side === 'stable_to_energy' ? STABLE_SCALE : ENERGY_SCALE
    const outScale = side === 'stable_to_energy' ? ENERGY_SCALE : STABLE_SCALE
    const inUnit = side === 'stable_to_energy' ? 'USDC' : 'kWh'
    const outUnit = side === 'stable_to_energy' ? 'kWh' : 'USDC'
    const parsedIn = parseScaledInt(payAmount, inScale)

    const quote = useMemo(() => {
        if (!parsedIn || energyReserveWh <= 0 || stableReserveMinor <= 0) {
            return { ok: false as const, reason: 'Enter a valid positive amount' }
        }
        return quoteSwapInt({
            energyReserveWh,
            stableReserveMinor,
            side,
            amountIn: parsedIn,
            feeBps,
        })
    }, [parsedIn, energyReserveWh, stableReserveMinor, side, feeBps])

    const receiveDisplay = quote.ok
        ? formatScaled(BigInt(quote.amountOut), outScale, side === 'stable_to_energy' ? 3 : 6)
        : '0.000'
    const feeDisplay = quote.ok
        ? formatScaled(BigInt(quote.feeAmount), inScale, side === 'stable_to_energy' ? 4 : 3)
        : '0'
    const minOut = quote.ok
        ? (BigInt(quote.amountOut) * BigInt(10000 - slippageBps)) / 10000n
        : 0n
    const minOutDisplay = quote.ok
        ? formatScaled(minOut, outScale, side === 'stable_to_energy' ? 3 : 6)
        : '0'

    const curveData = useMemo(() => buildCurveData(energyReserve, stableReserve), [energyReserve, stableReserve])
    const tvl = (energyReserve * price + stableReserve).toFixed(2)
    const spotPx = energyReserve > 0 ? (stableReserve / energyReserve).toFixed(5) : 'Unavailable'

    const loadLedger = async () => {
        if (source !== 'engine') {
            setLedger([])
            setLedgerError('Simulated ledger unavailable in mock/replay mode')
            return
        }
        try {
            const resp = await fetch(`${GATEWAY_URL}/market-ledger?limit=12`)
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
            const data = await resp.json()
            setLedger(Array.isArray(data.orders) ? data.orders : [])
            setWallet(data.demoWallet)
            setLedgerError(data.readOnly ? 'Read-only ledger' : null)
        } catch {
            setLedgerError('Simulated ledger offline')
        }
    }

    useEffect(() => {
        if (activeTab === 'execute' && source === 'engine' && fresh) {
            void loadLedger()
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, source, fresh, tick?.step])

    const live = source === 'engine' && fresh && !!tick
    const canSwap = !executing && live && (pending || ack || (quote.ok && !ledgerError &&
        tick.settlementMode === 'simulated' && Number.isSafeInteger(Number(parsedIn))))
    const oldRun = pending && pending.expectedRunId !== tick?.runId

    const handleSwap = async () => {
        if (!canSwap || !tick) return
        if (ack || oldRun) {
            sessionStorage.removeItem(pendingKey)
            setPending(null)
            setAck(false)
            setSwapResult(null)
            return
        }
        let order = pending
        setExecuting(true)
        setSwapResult(null)
        try {
            if (!order) {
                const terms = { side, amountIn: Number(parsedIn), minAmountOut: Number(minOut) }
                const { data: q } = await request('/quote', terms)
                if (q.status !== 'quoted' || !q.quoteId || q.runId !== tick.runId || q.feeBps !== feeBps ||
                    q.side !== side || q.amountIn !== terms.amountIn || !Number.isSafeInteger(q.amountOut) ||
                    q.amountOut < terms.minAmountOut) {
                    setSwapResult({ ok: false, text: 'Quote changed or unavailable · review the updated estimate' })
                    return
                }
                const next = { ...terms, commandId: crypto.randomUUID(), expectedRunId: tick.runId,
                    step: q.step, nodeId: 15, quoteId: q.quoteId }
                sessionStorage.setItem(pendingKey, JSON.stringify(next))
                order = next
                setPending(next)
            }
            const lookup = '/swap/' + order.commandId
            let recovered = !!pending
            let result = pending ? await request(lookup) : null
            // A 404 permits only an exact replay, including the original quote and ID.
            if (!result || result.code === 404) {
                result = await request('/execute-trade', order).catch(() => null)
                if (!result || result.code >= 500 || result.data.status === 'unknown') {
                    recovered = true
                    result = await request(lookup)
                }
            }
            const { data } = result
            if (data.commandId !== order.commandId || data.runId !== order.expectedRunId ||
                !['filled', 'expired', 'rejected'].includes(data.status)) throw new Error('Unconfirmed')
            if (data.status === 'filled') {
                const buy = order.side === 'stable_to_energy'
                const out = formatScaled(data.amountOut, buy ? ENERGY_SCALE : STABLE_SCALE, buy ? 3 : 6)
                setSwapResult({ ok: true, text: 'Filled · ' + out + (buy ? ' kWh' : ' USDC') +
                    ' · ' + data.deliveryId + ' (fee ' + data.feeBps + ' bps)' + (recovered ? ' · recovered' : '') })
                setAck(recovered)
            } else {
                setSwapResult({ ok: false, text: 'Rejected · ' + data.reason })
            }
            sessionStorage.removeItem(pendingKey)
            setPending(null)
            void loadLedger()
        } catch {
            setSwapResult({ ok: false, text: order ? 'Confirmation unknown · check the original order' : 'Quote unavailable · no order sent' })
        } finally {
            setExecuting(false)
        }
    }

    const handleZkAddLiquidity = async () => {
        const solar = parseFloat(zkSolar) || 0
        const load = parseFloat(zkLoad) || 0
        const stable = parseFloat(zkStable) || 0
        if (solar <= 0 || load < 0 || stable <= 0) return
        setZkExecuting(true); setZkError(null)
        const result = await executeZkSwap(solar, load, stable)
        setZkExecuting(false)
        if (result.success && result.txHash) setSwapResult({ ok: true, text: `Proof tx ${result.txHash}` })
        else if (result.error) setZkError(result.error)
    }

    const TABS = [
        { id: 'chart' as const, icon: '📈', label: 'Charts', grad: 'linear-gradient(135deg,#1565C0,#2563EB)', glow: 'rgba(37,99,235,0.40)' },
        { id: 'execute' as const, icon: '⚡', label: 'Execute', grad: 'linear-gradient(135deg,#B45309,#F59E0B)', glow: 'rgba(245,158,11,0.40)' },
    ]

    return (
        <motion.div {...fadeUp} className="min-h-full flex flex-col gap-5 p-5" style={{ background: '#0F1115' }}>
            <div className="flex items-center justify-between">
                <div className="flex items-start gap-2">
                    <div>
                        <h1 className="text-xl font-bold tracking-tight" style={{ color: '#EAE7DF' }}>AMM Trading Floor</h1>
                        <p className="text-[11px] mt-0.5 uppercase tracking-widest" style={{ color: '#5D7896' }}>
                            x · y = k · Integer Quotes · Simulated local ledger · Not on-chain
                        </p>
                    </div>
                    <div className="mt-0.5">
                        <PageInfo
                            title="Simulated AMM"
                            description={[
                                'Quotes use exact integer Wh (1 kWh = 1,000 Wh) and micro-USDC (1 USDC = 1,000,000) math matching the engine.',
                                'Simulated swaps update the local in-memory ledger only. On-chain settlement arrives in Phase 10.'
                            ]}
                        />
                    </div>
                </div>

                <div className="flex items-center gap-2 p-1.5 rounded-2xl"
                    style={{ background: '#0A0D10', border: '1px solid #1E2531', boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.5)' }}>
                    {TABS.map(tab => {
                        const isActive = activeTab === tab.id
                        return (
                            <motion.button
                                key={tab.id}
                                onClick={() => setActiveTab(tab.id)}
                                whileHover={{ scale: 1.04, y: -1 }}
                                whileTap={{ scale: 0.96, y: 2 }}
                                transition={{ type: 'spring', stiffness: 400, damping: 20 }}
                                className="relative px-5 py-2 rounded-xl text-[12px] font-bold tracking-wide border-0 cursor-pointer overflow-hidden"
                                style={{
                                    background: isActive ? tab.grad : 'rgba(255,255,255,0.04)',
                                    color: isActive ? '#fff' : '#5D7896',
                                    boxShadow: isActive
                                        ? `0 6px 18px ${tab.glow}, 0 2px 4px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.18)`
                                        : '0 2px 4px rgba(0,0,0,0.3), inset 0 1px 0 rgba(255,255,255,0.04)',
                                    transform: isActive ? 'translateY(-1px)' : 'translateY(0)',
                                }}
                            >
                                {isActive && <span className="absolute inset-x-0 top-0 h-px" style={{ background: 'rgba(255,255,255,0.28)' }} />}
                                <span className="flex items-center gap-1.5"><span>{tab.icon}</span><span>{tab.label}</span></span>
                            </motion.button>
                        )
                    })}
                </div>
            </div>

            {activeTab === 'chart' && (
                <div className="flex-1 flex flex-col gap-4 min-h-0">
                    <div className="flex items-center gap-2">
                        <p className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: '#5D7896' }}>Simulation snapshot</p>
                    </div>
                    <div className="rounded-2xl overflow-hidden flex-shrink-0" style={{ height: '360px', border: '1px solid #2A2E39' }}>
                        <SwapFeeChart />
                    </div>
                    <DarkCard className="flex-1 min-h-[260px] p-5 flex flex-col">
                        <div className="flex items-center justify-between mb-4 flex-shrink-0">
                            <div>
                                <p className="text-[13px] font-bold" style={{ color: '#EAE7DF' }}>Bonding Curve</p>
                                <p className="text-[11px] font-semibold mt-0.5" style={{ color: CH.line }}>
                                    x · y = {(energyReserve * stableReserve).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                                </p>
                            </div>
                            <div className="flex gap-8">
                                {[
                                    { label: 'Spot Price', val: spotPx, unit: 'USDC/kWh', color: '#4DA3FF' },
                                    { label: 'TVL', val: `$${tvl}`, unit: 'USD', color: '#00C878' },
                                ].map(s => (
                                    <div key={s.label} className="text-right">
                                        <p className="text-[9px] uppercase tracking-widest" style={{ color: '#5D7896' }}>{s.label}</p>
                                        <p className="text-[18px] font-bold tabular-nums" style={{ color: s.color }}>{s.val}</p>
                                        <p className="text-[9px]" style={{ color: '#5D7896' }}>{s.unit}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div className="flex-1 min-h-0">
                            <ResponsiveContainer width="100%" height="100%">
                                <AreaChart data={curveData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                                    <defs>
                                        <linearGradient id="curveGradD" x1="0" y1="0" x2="0" y2="1">
                                            <stop offset="5%" stopColor="rgba(37,99,235,0.25)" />
                                            <stop offset="95%" stopColor="rgba(37,99,235,0.02)" />
                                        </linearGradient>
                                    </defs>
                                    <CartesianGrid stroke={CH.grid} strokeDasharray="3 3" vertical={false} />
                                    <XAxis dataKey="x" tick={{ fill: CH.tick, fontSize: 9 }} tickLine={false} axisLine={false} />
                                    <YAxis tick={{ fill: CH.tick, fontSize: 9 }} tickLine={false} axisLine={false} />
                                    <Tooltip content={<CurveTooltip />} />
                                    <ReferenceLine x={parseFloat(energyReserve.toFixed(1))}
                                        stroke={CH.ref} strokeDasharray="5 3" strokeWidth={1.5}
                                        label={{ value: 'Current', fill: CH.ref, fontSize: 9, position: 'insideTopRight' }} />
                                    <Area type="monotone" dataKey="y" stroke={CH.line} strokeWidth={2.5}
                                        fill="url(#curveGradD)" dot={false} strokeLinejoin="round"
                                        activeDot={{ r: 5, fill: CH.line, strokeWidth: 2, stroke: '#0F1115' }} />
                                </AreaChart>
                            </ResponsiveContainer>
                        </div>
                    </DarkCard>
                </div>
            )}

            {activeTab === 'execute' && (
                <div className="flex-1 flex flex-col gap-4">
                    <div className="flex items-center justify-between">
                        <p className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: '#5D7896' }}>
                            Simulated local swap · not on-chain
                        </p>
                        <div className="flex gap-2">
                            <button type="button" onClick={() => { setSide('stable_to_energy'); setPayAmount('10'); setSwapResult(null) }}
                                className={`px-3 py-1 rounded-lg text-xs font-semibold border ${side === 'stable_to_energy' ? 'border-blue-500 bg-blue-500/20 text-blue-300' : 'border-slate-700 text-slate-400'}`}>
                                Buy kWh (USDC → kWh)
                            </button>
                            <button type="button" onClick={() => { setSide('energy_to_stable'); setPayAmount('10'); setSwapResult(null) }}
                                className={`px-3 py-1 rounded-lg text-xs font-semibold border ${side === 'energy_to_stable' ? 'border-emerald-500 bg-emerald-500/20 text-emerald-300' : 'border-slate-700 text-slate-400'}`}>
                                Sell kWh (kWh → USDC)
                            </button>
                        </div>
                    </div>

                    <DarkCard className="p-6 flex-shrink-0">
                        <div className="flex items-start gap-6">
                            <div className="w-44 flex-shrink-0 pt-1">
                                <p className="text-[15px] font-bold" style={{ color: '#EAE7DF' }}>Swap Energy</p>
                                <p className="text-[10px] mt-1" style={{ color: '#5D7896' }}>Exact integer Wh / micro-USDC</p>
                                <span className="inline-block mt-3 text-[10px] font-semibold px-2.5 py-1 rounded-full"
                                    style={{ background: 'rgba(156,111,255,0.12)', color: '#9C6FFF' }}>
                                    Fee {(feeBps / 100).toFixed(2)}% ({feeBps} bps)
                                </span>
                            </div>

                            <div className="flex-1 flex items-center gap-3">
                                <div className="flex-1">
                                    <p className="text-[9px] uppercase tracking-widest mb-1.5" style={{ color: '#5D7896' }}>You Pay</p>
                                    <div className="flex items-center gap-2 p-3 rounded-xl border"
                                        style={{ background: 'rgba(255,255,255,0.03)', borderColor: '#2A2E39' }}>
                                        <input type="number" aria-label="Pay amount" value={payAmount} onChange={e => setPayAmount(e.target.value)}
                                            className="flex-1 text-[22px] font-bold bg-transparent outline-none w-0"
                                            style={{ color: '#EAE7DF' }} />
                                        <span className="px-2 py-1 rounded-lg text-[9px] font-bold flex-shrink-0"
                                            style={{ background: 'rgba(255,145,0,0.12)', color: '#FF9100' }}>{inUnit}</span>
                                    </div>
                                </div>
                                <div className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 mt-4"
                                    style={{ background: 'rgba(77,163,255,0.10)', color: '#4DA3FF', fontSize: 14 }}>→</div>
                                <div className="flex-1">
                                    <p className="text-[9px] uppercase tracking-widest mb-1.5" style={{ color: '#5D7896' }}>Quote Output</p>
                                    <div className="flex items-center gap-2 p-3 rounded-xl border"
                                        style={{ background: 'rgba(0,200,120,0.05)', borderColor: 'rgba(0,200,120,0.2)' }}>
                                        <p data-testid="swap-quote-out" className="flex-1 text-[22px] font-bold" style={{ color: '#00C878' }}>{receiveDisplay}</p>
                                        <span className="px-2 py-1 rounded-lg text-[9px] font-bold flex-shrink-0"
                                            style={{ background: 'rgba(0,200,120,0.12)', color: '#00C878' }}>{outUnit}</span>
                                    </div>
                                </div>
                            </div>

                            <div className="w-60 flex-shrink-0 flex flex-col gap-3">
                                <div className="rounded-xl p-3 space-y-1.5"
                                    style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid #2A2E39' }}>
                                    {[
                                        { label: 'Fee Amount', val: `${feeDisplay} ${inUnit}`, color: '#9C6FFF' },
                                        { label: 'Price Impact', val: quote.ok ? `${(quote.priceImpactBps / 100).toFixed(2)}%` : '—', color: quote.ok && quote.priceImpactBps > 100 ? '#FF4D6D' : '#00C878' },
                                        { label: 'Min Output', val: `${minOutDisplay} ${outUnit}`, color: '#EAE7DF' },
                                        { label: 'Mode', val: 'Simulated', color: '#38BDF8' },
                                    ].map(r => (
                                        <div key={r.label} className="flex justify-between">
                                            <span className="text-[9px]" style={{ color: '#5D7896' }}>{r.label}</span>
                                            <span className="text-[10px] font-bold font-mono" style={{ color: r.color }}>{r.val}</span>
                                        </div>
                                    ))}
                                    <div className="flex items-center justify-between pt-1">
                                        <span className="text-[9px]" style={{ color: '#5D7896' }}>Slippage guard</span>
                                        <select aria-label="Slippage tolerance" value={slippageBps} onChange={e => setSlippageBps(Number(e.target.value))}
                                            className="rounded bg-slate-900 border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200">
                                            <option value={50}>0.5%</option>
                                            <option value={100}>1.0%</option>
                                            <option value={200}>2.0%</option>
                                        </select>
                                    </div>
                                </div>
                                {wallet && live && <p className="text-xs">Demo wallet · {formatScaled(wallet.energyWh, ENERGY_SCALE, 3)} kWh · {formatScaled(wallet.stableMinor, STABLE_SCALE, 6)} USDC</p>}
                                {pending && <p className="text-xs break-all">{oldRun ? 'Run ended · result unknown. Cannot replay.' : 'Awaiting confirmation'} {pending.commandId}</p>}
                                {live && tick.settlementMode !== 'simulated' && <p>Read-only physics · trading disabled</p>}
                                <button type="button" onClick={handleSwap} disabled={!canSwap}
                                    className="w-full py-3 rounded-xl font-bold text-xs border-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                                    style={{ background: canSwap ? 'linear-gradient(135deg,#1565C0,#2563EB)' : '#1E2531', color: canSwap ? '#fff' : '#FBBF24' }}>
                                    {executing ? 'Submitting…' : source !== 'engine' || !fresh ? 'Live engine required' : oldRun ? 'Dismiss ended run' : pending ? 'Check original order' : ack ? 'Acknowledge fill' : 'Execute Simulated Swap'}
                                </button>
                                {swapResult && (
                                    <p role="status" className={`text-[10px] font-mono break-words ${swapResult.ok ? 'text-emerald-400' : 'text-amber-300'}`}>
                                        {swapResult.text}
                                    </p>
                                )}
                            </div>
                        </div>
                    </DarkCard>

                    <div className="grid grid-cols-3 gap-4">
                        <DarkCard className="p-5 flex flex-col">
                            <div className="flex justify-between items-center mb-4">
                                <p className="text-[13px] font-bold" style={{ color: '#EAE7DF' }}>Pool Reserves</p>
                                <button type="button" onClick={() => fetchReserves()} disabled={reserves.isLoading}
                                    className="text-[9px] font-semibold px-2 py-1 rounded-lg"
                                    style={{ color: '#4DA3FF', background: 'rgba(77,163,255,0.08)' }}>
                                    {reserves.isLoading ? '…' : 'Refresh'}
                                </button>
                            </div>
                            <div className="flex-1 flex flex-col justify-center gap-5">
                                {[
                                    { label: 'Energy x', val: energyReserve.toFixed(3), unit: `kWh (${energyReserveWh.toLocaleString()} Wh)`, color: '#4DA3FF', pct: Math.min(100, energyReserve / 90) },
                                    { label: 'Stable y', val: stableReserve.toFixed(2), unit: `USDC (${stableReserveMinor.toLocaleString()} µ)`, color: '#00C878', pct: Math.min(100, stableReserve / 20) },
                                ].map(r => (
                                    <div key={r.label}>
                                        <div className="flex justify-between mb-2">
                                            <span className="text-[11px]" style={{ color: '#5D7896' }}>{r.label}</span>
                                            <span className="text-[12px] font-bold font-mono" style={{ color: r.color }}>
                                                {r.val} <span className="text-[9px] font-normal" style={{ color: '#5D7896' }}>{r.unit}</span>
                                            </span>
                                        </div>
                                        <div className="h-2.5 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.06)' }}>
                                            <motion.div className="h-full rounded-full"
                                                animate={{ width: `${r.pct}%` }}
                                                style={{ background: `linear-gradient(90deg, ${r.color}44, ${r.color})` }}
                                                transition={{ duration: 0.7, ease: 'easeOut' }} />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </DarkCard>

                        <DarkCard className="p-5 flex flex-col">
                            <p className="text-[13px] font-bold mb-1" style={{ color: '#EAE7DF' }}>ZK Add Liquidity</p>
                            <p className="text-[9px] mb-4" style={{ color: '#5D7896' }}>Experimental legacy path (Phase 11 verifies proofs).</p>
                            <div className="flex-1 flex flex-col gap-3">
                                {[
                                    { label: 'Total Solar (kW)', val: zkSolar, set: setZkSolar },
                                    { label: 'Total Load (kW)', val: zkLoad, set: setZkLoad },
                                    { label: 'Stable to Add (USDC)', val: zkStable, set: setZkStable },
                                ].map(({ label, val, set }) => (
                                    <div key={label}>
                                        <label className="text-[9px] block mb-1" style={{ color: '#5D7896' }}>{label}</label>
                                        <input type="number" value={val} onChange={e => set(e.target.value)}
                                            className="w-full px-3 py-2 rounded-xl text-[13px] border outline-none"
                                            style={{ background: 'rgba(255,255,255,0.03)', borderColor: '#2A2E39', color: '#EAE7DF' }} />
                                    </div>
                                ))}
                            </div>
                            <motion.button onClick={handleZkAddLiquidity} whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}
                                disabled={zkExecuting}
                                className="mt-4 w-full py-3 rounded-xl font-bold text-[13px] border-0 cursor-pointer"
                                style={{
                                    background: zkExecuting ? '#1E2531' : 'linear-gradient(135deg,#00A152,#00C878)',
                                    color: zkExecuting ? '#5D7896' : '#fff',
                                }}>
                                {zkExecuting ? 'Generating proof…' : 'Execute ZK Add Liquidity'}
                            </motion.button>
                            {zkError && <p className="text-[9px] mt-2" style={{ color: '#FF4D6D' }}>{zkError}</p>}
                        </DarkCard>

                        <DarkCard className="p-5 flex flex-col max-h-[340px]">
                            <div className="flex items-center justify-between mb-3">
                                <p className="text-sm font-bold text-slate-200">Simulated ledger</p>
                                <button type="button" onClick={() => void loadLedger()}
                                    className="text-[9px] font-semibold px-2 py-1 rounded-lg text-sky-300 bg-sky-500/10">
                                    Refresh
                                </button>
                            </div>
                            {ledgerError && <p className="text-xs text-amber-300">{ledgerError}</p>}
                            <div className="flex-1 overflow-y-auto space-y-1.5 font-mono text-[10px]">
                                {!ledgerError && ledger.length === 0 && (
                                    <p className="text-slate-400">No simulated orders recorded yet.</p>
                                )}
                                {ledger.map(order => (
                                    <div key={order.commandId} className="rounded-lg px-2.5 py-2 border border-slate-800 bg-slate-900/60">
                                        <div className="flex justify-between">
                                            <span className={order.status === 'filled' ? 'text-emerald-400' : 'text-amber-300'}>
                                                {order.status.toUpperCase()} · s{order.step}
                                            </span>
                                            <span className="text-slate-400">{order.feeBps} bps</span>
                                        </div>
                                        <p className="text-slate-200 truncate">
                                            {order.side === 'stable_to_energy'
                                                ? `${formatScaled(order.amountIn, STABLE_SCALE, 2)} USDC → ${order.amountOut ? formatScaled(order.amountOut, ENERGY_SCALE, 3) : '0'} kWh`
                                                : `${formatScaled(order.amountIn, ENERGY_SCALE, 3)} kWh → ${order.amountOut ? formatScaled(order.amountOut, STABLE_SCALE, 4) : '0'} USDC`}
                                        </p>
                                        <p className="text-slate-500 truncate">{order.deliveryId || order.reason || order.commandId}</p>
                                    </div>
                                ))}
                            </div>
                        </DarkCard>
                    </div>
                </div>
            )}
        </motion.div>
    )
}
