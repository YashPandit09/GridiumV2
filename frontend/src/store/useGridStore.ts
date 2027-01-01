import { create } from 'zustand'
import type { OhlcCandle } from '../hooks/useOhlcAggregator'
import type fixture from '../../../fixtures/tick-v1.json'

export type EventType = 'SWAP' | 'ZK_VERIFIED' | 'SLASH' | 'CHAOS' | 'LIQUIDITY'
export type Source = 'engine' | 'mock' | 'replay'
export type Tick = Omit<typeof fixture, 'settlementMode'> & {
    settlementMode: 'unavailable' | 'simulated'
    receivedAt?: string
}
export type GridNode = Tick['nodes'][number]
export interface GridEvent {
    id: string
    runId: string
    type: EventType
    message: string
    timestamp: number
    nodeId?: number
    side?: string
    deliveryId?: string
}

const empty = {
    gridLoad: 0, generation: 0, price: 0, swapFee: 0, energyReserve: 0,
    stableReserve: 0, reward: 0, gridImbalance: 0, batterySoc: 0,
    nodes: [] as GridNode[], tick: null as Tick | null, connected: false,
    fresh: false, lastTickAt: 0, fault: '', gap: '', command: '', pending: false,
    events: [] as GridEvent[], ohlcCandles: [] as OhlcCandle[],
}

export interface GridState extends Readonly<typeof empty> {
    source: Source
    selectSource: (source: Source) => void
    applyTick: (tick: Tick, reset: boolean, gap: number, completed: OhlcCandle | null) => void
    pushEvent: (event: GridEvent) => void
}

export const useGridStore = create<GridState>((set) => ({
    ...empty, source: 'engine',
    selectSource: source => set(s => s.source === source ? s : { ...empty, source }),
    applyTick: (tick, reset, gap, completed) => set(s => {
        if (tick.source !== s.source) return s
        const { gridLoad, generation, price, swapFee, energyReserve, stableReserve,
            reward, gridImbalance, batterySoc, nodes } = tick
        return {
            gridLoad, generation, price, swapFee, energyReserve, stableReserve,
            reward, gridImbalance, batterySoc, nodes, tick,
            lastTickAt: Date.now(), fresh: s.source === 'engine' && s.connected, fault: '',
            ...(reset ? { events: [], ohlcCandles: [], command: '', pending: false } : {}),
            gap: gap ? `Missing steps ${tick.step - gap}–${tick.step - 1}` : reset ? '' : s.gap,
            ohlcCandles: reset ? [] : completed ? [...s.ohlcCandles, completed].slice(-500) : s.ohlcCandles,
        }
    }),
    pushEvent: event => set(s => {
        if (event.runId !== s.tick?.runId || s.events.some(e => e.id === event.id)) return s
        return { events: [event, ...s.events].slice(0, 50) }
    }),
}))
