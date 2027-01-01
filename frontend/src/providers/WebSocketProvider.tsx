import { useEffect, useRef, type ReactNode } from 'react'
import { io, type Socket } from 'socket.io-client'
import { useGridStore, type Tick } from '../store/useGridStore'
import { useOhlcAggregator } from '../hooks/useOhlcAggregator'
import { SocketContext } from './SocketContext'
import { cursor, timeFault } from '../../../shared/telemetry.mjs'
import fixture from '../../../fixtures/tick-v1.json'

const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : window.location.origin)
const configured = Number(import.meta.env.VITE_STALE_MS)
const threshold = Number.isFinite(configured) && configured > 0 ? configured : 1500
const { getState, setState } = useGridStore

function canAct() {
    const s = getState()
    return s.connected && s.source === 'engine' && s.fresh && !s.fault
        && !timeFault(s.tick, Date.now(), threshold, true)
        && s.tick?.runId !== 'legacy'
}

function mockTick(step: number): Tick {
    const nodes = fixture.nodes.map((node, index) => {
        const gen = Number((node.generationKW * (0.8 + 0.2 * Math.cos(step / 8 + index))).toFixed(2))
        return { ...node, current_gen: gen, generationKW: gen }
    })
    const generation = Number(nodes.reduce((total, n) => total + n.generationKW, 0).toFixed(2))
    const timestamp = Date.now()
    const swapFee = Number((1.5 + Math.sin(step / 7)).toFixed(3))
    return { ...fixture, step, source: 'mock', runId: 'demo', eventId: 'demo:' + step,
        nodes, generation, timestamp, observedAt: new Date(timestamp).toISOString(),
        episode: Math.ceil(step / 48), episodeStep: (step - 1) % 48 + 1,
        simTime: new Date(Date.UTC(2000, 0, 1) + (step - 1) * 1800000).toISOString(),
        hour: ((step - 1) % 48) / 2, gridImbalance: Number((generation - fixture.gridLoad).toFixed(2)),
        swapFee, feeBps: Number((swapFee * 100).toFixed(1)), ddpgActive: false, policyMode: 'unavailable',
        settlementMode: 'unavailable' }
}

export default function WebSocketProvider({ children }: { children: ReactNode }) {
    const source = useGridStore(s => s.source)
    const requestRef = useRef<string | null>(null)
    const socketRef = useRef<Socket | null>(null)
    const { push, reset } = useOhlcAggregator()

    function emit(event: string) {
        const socket = socketRef.current
        const { tick, pending } = getState()
        if (pending) return
        if (!socket?.connected || !tick || !canAct()) {
            setState({ command: 'Rejected · live engine required' })
            return
        }
        const commandId = crypto.randomUUID()
        const name = event.replace('chaos:', '')
        requestRef.current = commandId
        const label = name.replaceAll('_', ' ')
        setState({ pending: true, command: `Requested · ${label}` })
        socket.timeout(2500).emit(event, { commandId, expectedRunId: tick.runId },
            (error: Error | null, ack: { status: string, event: string, commandId: string, runId: string, effectiveStep: number, reason?: string }) => {
                if (requestRef.current !== commandId || socket !== socketRef.current || getState().tick?.runId !== tick.runId || !getState().pending) return
                const ok = !error && canAct() && !timeFault(tick, Date.now(), threshold, true)
                    && ack?.commandId === commandId && ack.runId === tick.runId
                    && ack.event === name && ack.status === (name === 'reset' ? 'cleared' : 'injected')
                    && Number.isSafeInteger(ack.effectiveStep) && ack.effectiveStep > 0
                setState({ pending: false, command: ok ? `${label} · ${ack.status} for step ${ack.effectiveStep}`
                    : `Rejected · ${ack?.reason || 'No live acknowledgement'}` })
            })
    }

    useEffect(() => {
        const accept = cursor()
        reset()
        const ingest = (tick: Tick) => {
            if (getState().source !== source) return
            if (source === 'engine' && tick?.source === source) {
                const reason = timeFault(tick, Date.now(), threshold, true)
                if (reason) {
                    setState({ fresh: false, fault: reason, pending: false, command: '' })
                    return
                }
            }
            // A frame from another source must never retire the active run.
            const result = tick?.source === source ? accept(tick) : { accepted: false, reason: 'Wrong source' }
            if (!result.accepted) {
                if (result.reason !== 'Duplicate or late step') setState({ fresh: false, fault: 'Invalid telemetry', pending: false, command: '' })
                return
            }
            if (result.reset) reset()
            const { completed } = push(tick.swapFee, tick.timestamp)
            getState().applyTick(tick, Boolean(result.reset), result.gap ?? 0, completed)
        }
        if (source === 'replay') {
            ingest({ ...fixture, source: 'replay', settlementMode: fixture.settlementMode === 'simulated' ? 'simulated' : 'unavailable' })
            return
        }
        if (source === 'mock') {
            let step = 1
            ingest(mockTick(step))
            const timer = setInterval(() => ingest(mockTick(++step)), 500)
            return () => clearInterval(timer)
        }

        const socket = io(SOCKET_URL, {
            transports: ['websocket'], reconnectionDelay: 350,
            auth: done => {
                const tick = getState().tick
                done(tick?.source === 'engine' ? {lastTick: {runId: tick.runId, step: tick.step}} : {})
            },
        })
        socketRef.current = socket
        socket.on('connect', () => setState({ connected: true, fresh: false, fault: 'Waiting for next step' }))
        const disconnected = () => setState({ connected: false, fresh: false, fault: 'Gateway offline',
            pending: false, command: getState().pending ? 'Rejected · disconnected' : '' })
        socket.on('disconnect', disconnected)
        socket.on('connect_error', disconnected)
        socket.on('simulation_tick', ingest)
        socket.on('feed_status', ({ reason }) => setState(s => ({
            fresh: false, fault: reason,
            ...(s.pending ? { pending: false, command: `Rejected · ${reason}` } : {}),
        })))
        socket.on('grid_event', event => {
            if (canAct() && ['CHAOS', 'SLASH', 'SWAP'].includes(event.type)) getState().pushEvent(event)
        })
        const watchdog = setInterval(() => {
            const s = getState()
            if (s.fresh && timeFault(s.tick, Date.now(), threshold, true)) {
                setState({ fresh: false, fault: 'No new step',
                    ...(s.pending ? { pending: false, command: 'Rejected · stale engine' } : {}) })
            }
        }, Math.min(100, threshold))
        return () => {
            socketRef.current = null
            socket.removeAllListeners()
            socket.disconnect()
            clearInterval(watchdog)
        }
    }, [source, push, reset])

    return <SocketContext.Provider value={{ emit }}>{children}</SocketContext.Provider>
}
