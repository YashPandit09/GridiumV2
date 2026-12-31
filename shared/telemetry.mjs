// The gateway and the browser use the same semantic checks. Never infer a
// household from a grid total. Aliases may only describe the same observation.
const units = { power: 'kW', charge: '%', fee: 'bps', energy: 'Wh', stable: 'micro-USDC', price: 'USDC/kWh' }
const near = (a, b, tolerance = 1e-7) => Math.abs(a - b) <= tolerance + 1e-9
const isUTC = s => typeof s === 'string' && s.endsWith('Z') && Number.isFinite(Date.parse(s))
const positiveInt = n => Number.isSafeInteger(n) && n > 0
const natural = n => Number.isFinite(n) && n >= 0
const timeAt = step => new Date(Date.UTC(2000, 0, 1, 0, 30) + step * 1800000).toISOString()

// A legacy run is scoped to this adapter. Never upgrade a broken v1 record.
export function adaptLegacy(raw) {
    if (!raw || raw.schemaVersion !== undefined) return raw
    if (!positiveInt(raw.step) || !positiveInt(raw.timestamp) || !Array.isArray(raw.nodes)
        || raw.timestamp > 8.64e15 || raw.step > 1e9 || raw.runId || raw.eventId) return null
    const nodes = raw.nodes.map(n => ({
        ...n, nodeId: Number(/^(?:0xNode_|node_)(\d+)$/.exec(n?.id)?.[1]),
        generationKW: n?.current_gen, loadKW: n?.current_load, socPct: n?.battery_soc,
    }))
    const step = raw.step
    return {
        ...raw, nodes, schemaVersion: 1, runId: 'legacy', eventId: 'legacy:' + step, step,
        episode: Math.ceil(step / 48), episodeStep: (step - 1) % 48 + 1,
        observedAt: new Date(raw.timestamp).toISOString(), simTime: timeAt(step),
        hour: ((step + 1) % 48) / 2, intervalHours: 0.5, source: 'engine', units,
        feeBps: raw.swapFee * 100, energyWh: Math.round(raw.energyReserve * 1000),
        stableMinor: Math.round(raw.stableReserve * 1e6),
        policyMode: 'unavailable', settlementMode: 'unavailable',
        slashEvents: raw.slashEvents ?? raw.events, events: raw.events ?? raw.slashEvents,
    }
}

export function complete(t) {
    if (!t || t.schemaVersion !== 1 || !positiveInt(t.step)
        || typeof t.runId !== 'string' || !/^[\w-]{1,80}$/.test(t.runId)
        || t.eventId !== t.runId + ':' + t.step || t.episode !== Math.ceil(t.step / 48)
        || t.episodeStep !== (t.step - 1) % 48 + 1
        || !['engine', 'mock', 'replay'].includes(t.source)
        || !isUTC(t.simTime) || !isUTC(t.observedAt) || !positiveInt(t.timestamp)
        || Date.parse(t.observedAt) !== t.timestamp || t.intervalHours !== 0.5
        || (t.receivedAt !== undefined && !isUTC(t.receivedAt))
        || !natural(t.hour) || t.hour >= 24
        || !Object.entries(units).every(([k, value]) => t.units?.[k] === value)
        || !Array.isArray(t.nodes) || t.nodes.length !== 15
        || !Array.isArray(t.slashEvents) || !Array.isArray(t.events)
        || JSON.stringify(t.events) !== JSON.stringify(t.slashEvents)
        || ![t.gridLoad, t.generation, t.batterySoc, t.swapFee, t.feeBps, t.price,
            t.energyReserve, t.stableReserve].every(natural)
        || !Number.isFinite(t.reward) || !Number.isFinite(t.gridImbalance)
        || !['pretrained','online','fallback_baseline','unavailable'].includes(t.policyMode)
        || !['unavailable','simulated'].includes(t.settlementMode) || typeof t.ddpgActive !== 'boolean'
        || !Number.isSafeInteger(t.energyWh) || !Number.isSafeInteger(t.stableMinor)
        || !near(t.energyWh, t.energyReserve * 1000) || !near(t.stableMinor, t.stableReserve * 1e6)
        || !near(t.feeBps, t.swapFee * 100) || t.feeBps < 10 || t.feeBps > 500) return false
    if (t.physicsVersion !== undefined) {
        if (typeof t.physicsVersion !== 'string' || !t.physicsVersion
            || Date.parse(t.simTime) !== Date.UTC(2000, 0, 1) + (t.step - 1) * 1800000
            || t.hour !== ((t.step - 1) % 48) / 2) return false
    }
    if (t.batterySoc > 100 || t.slashEvents.length > 15 || t.slashEvents.some(e =>
        !e || !/^0xNode_([0-9]|1[0-4])$/.test(e.node) || !natural(e.penalty_usdc))) return false
    const ids = new Set()
    let power = 0, load = 0, charge = 0
    for (const n of t.nodes) {
        if (!n || !Number.isInteger(n.nodeId) || n.nodeId < 0 || n.nodeId >= 15 || ids.has(n.nodeId)
            || !['0xNode_' + n.nodeId, 'node_' + n.nodeId].includes(n.id)
            || ![n.generationKW, n.loadKW, n.socPct].every(natural) || n.socPct > 100
            || n.generationKW !== n.current_gen || n.loadKW !== n.current_load
            || n.socPct !== n.battery_soc) return false
        ids.add(n.nodeId)
        power += n.generationKW
        load += n.loadKW
        charge += n.socPct
    }
    return near(power, t.generation, .08) && near(load, t.gridLoad, .08)
        && near(t.gridImbalance, t.generation - t.gridLoad, .015)
        && near(t.batterySoc, charge / 15, t.runId === 'legacy' ? .1 : .0005)
}

export function cursor() {
    let last
    const retired = new Set()
    return tick => {
        if (!complete(tick)) return { accepted: false, reason: 'Incomplete or conflicting telemetry' }
        const key = tick.source + ':' + tick.runId
        if (retired.has(key)) return { accepted: false, reason: 'Retired run' }
        const reset = last?.key !== key
        if (!reset && tick.step <= last.step) return { accepted: false, reason: 'Duplicate or late step' }
        if (reset && last) {
            retired.add(last.key)
            if (retired.size > 32) retired.delete(retired.values().next().value)
        }
        const gap = reset ? 0 : tick.step - last.step - 1
        last = { key, step: tick.step }
        return { accepted: true, reset, gap }
    }
}

export function healthyCount(nodes) {
    return nodes.filter(n => n.socPct > 20).length
}

// Local engine, gateway and browser share a wall clock. Neither hop may
// restart the freshness window. Historical mock/replay data bypasses this gate.
export function timeFault(tick, now, threshold = 1500, viaGateway = false) {
    const observed = tick?.timestamp
    const received = viaGateway ? Date.parse(tick?.receivedAt) : now
    if (!positiveInt(observed) || !Number.isFinite(received)) return 'Invalid telemetry time'
    if (observed > received || received > now) return 'Check clock synchronization'
    if (now - observed >= threshold) return 'Stale engine observation'
    return ''
}
