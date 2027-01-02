import { memo, Suspense, useMemo, useRef, useState, useEffect } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Canvas } from '@react-three/fiber'
import { OrbitControls, Stars, Html } from '@react-three/drei'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import * as THREE from 'three'
import { healthyCount } from '../../../../shared/telemetry.mjs'
import { useGridStore } from '../../store/useGridStore'
import ProsumerNode, { type ProsumerNodeData, type NodeBehavior } from './ProsumerNode'
import AMMCore from './AMMCore'
import ParticleFlow from './ParticleFlow'

const NODE_COUNT = 15  // Match Python physics (was 12)

// ── Golden-ratio node positions — computed once at module level ────
const NODE_POSITIONS: [number, number, number][] = (() => {
    const phi = Math.PI * (3 - Math.sqrt(5))
    return Array.from({ length: NODE_COUNT }, (_, i) => {
        const y = 1 - (i / Math.max(1, NODE_COUNT - 1)) * 2
        const r = Math.sqrt(1 - y * y)
        const theta = phi * i
        return [Math.cos(theta) * r * 5.2, y * 2.3, Math.sin(theta) * r * 5.2]
    })
})()

// ── Static line geometry — built once ─────────────────────────────
const CONNECTION_GEO = (() => {
    const pts: THREE.Vector3[] = []
    const origin = new THREE.Vector3(0, 0, 0)
    NODE_POSITIONS.forEach(p => pts.push(origin.clone(), new THREE.Vector3(...p)))
    return new THREE.BufferGeometry().setFromPoints(pts)
})()

// ── Static materials — shared across renders ───────────────────────
const LINE_MAT = new THREE.LineBasicMaterial({ color: '#94A3B8', transparent: true, opacity: 0.18 })
const FLOOR_MAT = new THREE.MeshBasicMaterial({ color: '#64748B', wireframe: true, transparent: true, opacity: 0.09 })
const FLOOR_GEO = new THREE.PlaneGeometry(32, 32, 20, 20)



// ── Static grid floor — no useFrame ───────────────────────────────
function GridFloor() {
    return (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.1, 0]}
            geometry={FLOOR_GEO} material={FLOOR_MAT} />
    )
}

// ── AMMCore + nodes batched into ONE useFrame each ─────────────────
// (ProsumerNode already has its own minimal useFrame)

// ── Scene — React.memo prevents re-render from unrelated store ticks
const Scene = memo(function Scene({ orbitRef, selectedTrade }: {
    orbitRef: React.RefObject<OrbitControlsImpl | null>
    selectedTrade: { deliveryId: string, nodeId: number, side: string } | null
}) {
    const { energyReserve, stableReserve, events, nodes: storeNodes } = useGridStore()

    const nodes: ProsumerNodeData[] = useMemo(() => {
        return storeNodes.map(n => {
            const excess = n.generationKW - n.loadKW
            const behavior: NodeBehavior = excess > 1.2 ? 'selling' : excess < -1.2 ? 'buying' : 'neutral'
            return {
                id: n.nodeId, position: NODE_POSITIONS[n.nodeId], behavior,
                generation: n.generationKW, consumption: n.loadKW, batterySoc: n.socPct / 100,
            }
        })
    }, [storeNodes])

    const activeFlows = useMemo(() => {
        const origin: [number, number, number] = [0, 0, 0]
        if (selectedTrade) {
            const buy = selectedTrade.side === 'stable_to_energy'
            return [{
                from: buy ? origin : NODE_POSITIONS[selectedTrade.nodeId],
                to: buy ? NODE_POSITIONS[selectedTrade.nodeId] : origin,
                color: buy ? '#2563EB' : '#16A34A',
                count: 6,
                speed: 0.9,
            }]
        }
        return events
            .filter(e => (e.type === 'SWAP' || e.type === 'LIQUIDITY') &&
                Number.isInteger(e.nodeId) && (e.nodeId as number) >= 0 && (e.nodeId as number) < NODE_COUNT)
            .slice(0, 3)
            .map(e => {
                const pos = NODE_POSITIONS[e.nodeId as number]
                const buy = e.side === 'stable_to_energy'
                return {
                    from: buy ? origin : pos,
                    to: buy ? pos : origin,
                    color: buy ? '#2563EB' : '#16A34A',
                    count: 3,
                    speed: 0.5,
                }
            })
    }, [events, selectedTrade])

    return (
        <>
            <ambientLight intensity={1.2} color="#ffffff" />
            <directionalLight position={[4, 7, 4]} intensity={0.4} color="#E0ECFF" castShadow={false} />

            <Stars radius={30} depth={16} count={100} factor={0.7} saturation={0} fade speed={0} />

            <GridFloor />

            <group>
                <AMMCore energyReserve={energyReserve} stableReserve={stableReserve} />
                <Html
                    position={[0, 1.7, 0]}
                    center
                    wrapperClass="pointer-events-none"
                >
                    <div className="pointer-events-none bg-slate-900/80 border border-blue-500/30 text-blue-400 text-xs font-mono px-2 py-1 rounded backdrop-blur-sm whitespace-nowrap">
                        [ Gridium AMM Liquidity Pool ]
                    </div>
                </Html>
            </group>

            <lineSegments geometry={CONNECTION_GEO} material={LINE_MAT} />

            {nodes.map(node => (
                <group key={node.id}>
                    <ProsumerNode data={node} />
                    {node.id === 0 && (
                        <Html
                            position={[node.position[0], node.position[1] + 0.9, node.position[2]]}
                            center
                            wrapperClass="pointer-events-none"
                        >
                            <div className="pointer-events-none bg-slate-900/80 border border-slate-700/50 text-slate-300 text-[10px] font-mono px-2 py-1 rounded backdrop-blur-sm whitespace-nowrap">
                                Node #{node.id} · {node.generation.toFixed(2)} kW
                            </div>
                        </Html>
                    )}
                </group>
            ))}

            {activeFlows.map((flow, i) => (
                <ParticleFlow key={i} from={flow.from} to={flow.to} color={flow.color} speed={flow.speed} count={flow.count} />
            ))}

            <OrbitControls
                ref={orbitRef}
                enablePan={false}
                enableZoom
                minDistance={4}
                maxDistance={13}
                maxPolarAngle={Math.PI * 0.72}
                autoRotate
                autoRotateSpeed={0.22}
                dampingFactor={0.08}
                enableDamping
            />
        </>
    )
})

// ── Canvas wrapper ─────────────────────────────────────────────────
export default function MicrogridCanvas() {
    const navigate = useNavigate()
    const [searchParams] = useSearchParams()
    const orbitRef = useRef<OrbitControlsImpl>(null)
    const [canRender] = useState(() => {
        try {
            const context = document.createElement('canvas').getContext('webgl2')
            context?.getExtension('WEBGL_lose_context')?.loseContext()
            return !!context
        } catch { return false }
    })
    const [visible, setVisible] = useState(true)
    const run = useGridStore(s => s.source === 'engine' && s.fresh ? s.tick?.runId : undefined)
    const [verified, setVerified] = useState<{run: string, deliveryId: string, nodeId: number, side: string} | null>(null)
    const requested = useMemo(() => {
        const deliveryId = searchParams.get('fill')
        const rawNode = searchParams.get('node')
        const side = searchParams.get('side')
        if (!deliveryId || rawNode === null || !side || !['stable_to_energy', 'energy_to_stable'].includes(side)) return null
        const nodeId = Number(rawNode)
        if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId >= NODE_COUNT) return null
        return { deliveryId, nodeId, side }
    }, [searchParams])

    useEffect(() => {
        if (!requested || !run) return
        const controller = new AbortController()
        const base = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : location.origin)
        fetch(base + '/terminal', {signal:controller.signal})
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                if (!controller.signal.aborted && data?.runId === run && data.fills.some(
                    (fill: typeof requested) => fill.deliveryId === requested.deliveryId &&
                        fill.nodeId === requested.nodeId && fill.side === requested.side
                )) setVerified({...requested, run})
            }).catch(() => { /* Unverified links never create a trade. */ })
        return () => controller.abort()
    }, [requested,run])
    const selectedTrade = verified && verified.run === run && requested &&
        verified.deliveryId === requested.deliveryId && verified.side === requested.side &&
        verified.nodeId === requested.nodeId ? verified : null

    // Get store data for stats overlay
    const { nodes, generation, gridLoad, price } = useGridStore()
    const activeNodes = nodes.length
    const healthyNodes = healthyCount(nodes)
    const healthPercent = activeNodes ? Math.round(healthyNodes * 100 / activeNodes) : 0
    const zero = nodes.find(n => n.nodeId === 0)

    // Pause rendering when tab is hidden
    useEffect(() => {
        const handleVisibility = () => setVisible(!document.hidden)
        document.addEventListener('visibilitychange', handleVisibility)
        return () => document.removeEventListener('visibilitychange', handleVisibility)
    }, [])

    return (
        <div className="w-full h-full relative">
            {zero && <a href="/node/0" onClick={e => { e.preventDefault(); navigate('/node/0') }}
                data-testid="node-zero" className="absolute bottom-5 left-5 z-10 rounded-xl border border-slate-700 bg-slate-900/90 px-4 py-3 text-xs text-sky-300 hover:border-sky-400">
                Inspect node #0 → <span className="ml-3 font-mono text-slate-200">{zero.generationKW.toFixed(2)} kW solar · {zero.loadKW.toFixed(2)} kW load · {zero.socPct.toFixed(2)}% charge</span>
            </a>}
            {/* Stats Overlay - Top Left */}
            <div className="absolute top-4 left-4 z-10 flex gap-6 pointer-events-none">
                <div className="flex flex-col">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wider">Nodes</p>
                    <p className="text-lg font-semibold leading-tight text-blue-400">{activeNodes}</p>
                    <p className="text-[10px] text-slate-600 mt-0.5">{healthyNodes} of {activeNodes} healthy</p>
                </div>
                <div className="flex flex-col">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wider">Health</p>
                    <p className={`text-lg font-semibold leading-tight ${healthPercent > 90 ? 'text-emerald-400' : 'text-amber-400'}`}>{healthPercent}%</p>
                    <p className="text-[10px] text-slate-600 mt-0.5">{!activeNodes ? 'Unknown' : 'Telemetry only · check SOC for holds'}</p>
                </div>
                <div className="flex flex-col">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wider">Price</p>
                    <p className="text-lg font-semibold leading-tight text-slate-300">{price.toFixed(3)}</p>
                    <p className="text-[10px] text-slate-600 mt-0.5">USDC/kWh</p>
                </div>
                <div className="flex flex-col">
                    <p className="text-[10px] text-slate-500 uppercase tracking-wider">Flow</p>
                    <p className={`text-lg font-semibold leading-tight ${generation > gridLoad ? 'text-emerald-400' : 'text-amber-400'}`}>{(generation - gridLoad).toFixed(1)}</p>
                    <p className="text-[10px] text-slate-600 mt-0.5">{generation > gridLoad ? 'kW Surplus' : 'kW Deficit'}</p>
                </div>
            </div>

            <div className="absolute bottom-2 right-3 z-10 text-[9px] text-[#8B93A4] opacity-50 pointer-events-none">
                {canRender && 'Drag · Scroll to zoom · Click node to inspect'}
            </div>

            {selectedTrade && (
                <div data-testid="selected-trade-flow"
                    className="absolute bottom-5 right-5 z-10 rounded-xl border border-sky-500/60 bg-slate-900/95 px-4 py-3 text-xs text-sky-200">
                    Fill <span className="font-mono">{selectedTrade.deliveryId}</span> · Node #{selectedTrade.nodeId} ·{' '}
                    {selectedTrade.side === 'stable_to_energy' ? 'Pool → household' : 'Household → pool'}
                </div>
            )}
            {!canRender ? (
                <section aria-label="Household list" className="absolute inset-y-24 left-4 right-64 overflow-y-auto pr-3">
                    <p className="mb-3 text-sm text-slate-300">3D view unavailable. Select a household to inspect its readings.</p>
                    <div className="grid gap-2 lg:grid-cols-2 xl:grid-cols-3">
                        {nodes.map(node => <Link key={node.nodeId} to={'/node/' + node.nodeId}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400">
                            <strong className="text-sky-300">Household {node.nodeId}</strong>
                            <p>Solar {node.generationKW.toFixed(2)} kW · Load {node.loadKW.toFixed(2)} kW</p>
                            <p>Charge {node.socPct.toFixed(2)}%</p>
                        </Link>)}
                    </div>
                </section>
            ) : <Canvas
                camera={{ position: [0, 4.5, 11], fov: 55, near: 0.1, far: 100 }}
                gl={{
                    antialias: false,
                    alpha: true,
                    powerPreference: 'high-performance',
                    stencil: false,
                    depth: true,
                }}
                style={{ background: 'transparent' }}
                dpr={[1, 1]}
                flat
                performance={{ min: 0.5, max: 1 }}
                frameloop={visible ? "demand" : "never"}
            >
                <Suspense fallback={null}>
                    <Scene orbitRef={orbitRef} selectedTrade={selectedTrade} />
                </Suspense>
            </Canvas>}
        </div>
    )
}
