const Ajv = require('ajv')
const addFormats = require('ajv-formats')
const { adaptLegacy, cursor, timeFault } = require('../shared/telemetry.mjs')
const validate = addFormats(new Ajv()).compile(require('../schemas/tick.v1.json'))

function stream(io, engine, now = Date.now, { store = null, recovery = null, onStorageFault = null, emitDirect = true } = {}) {
    const accept = cursor()
    const emitted = new Set()
    const swapIds = new Set()
    let failures = 0
    let pending = false
    let processingMs = null
    const recent = []
    let latest
    let fault = 'Waiting for engine'
    let storageHealthy = true

    function fail(reason) {
        failures++
        if (fault !== reason) io.emit('feed_status', { reason })
        fault = reason
    }

    async function persist(fn) {
        if (!store) return true
        try {
            await fn()
            storageHealthy = true
            if (onStorageFault) onStorageFault('')
            return true
        } catch (err) {
            storageHealthy = false
            const msg = err?.message || 'Storage write failed'
            console.error('[PG] stream persist failed:', msg)
            if (onStorageFault) onStorageFault(msg)
            return false
        }
    }

    async function publishTick(tick, received) {
        const decision = accept(tick)
        if (!decision.accepted) {
            if (decision.reason !== 'Duplicate or late step') fail(decision.reason)
            return
        }
        if (decision.reset) recent.length = 0
        fault = ''
        latest = { ...tick, receivedAt: new Date(received).toISOString() }
        if (decision.gap) io.emit('stream_gap', {
            runId: tick.runId, from: tick.step - decision.gap, to: tick.step - 1,
        })
        recent.push(latest)
        if (recent.length > 8) recent.shift()
        io.emit('simulation_tick', latest)
        if (store && !recovery) {
            await persist(() => store.recordTick(latest))
        }
        tick.slashEvents.forEach((event, index) => io.emit('grid_event', {
            id: tick.eventId + ':slash:' + index, runId: tick.runId, type: 'SLASH',
            timestamp: tick.timestamp, message: `Simulated penalty · ${event.node} · ${event.penalty_usdc} USDC`,
        }))
    }

    // The reconnect handshake is synchronous so live broadcasts cannot overtake replay.
    function resume(position, send) {
        if (!latest || stale() || !position || position.runId !== latest.runId ||
            !Number.isSafeInteger(position.step) || position.step < 1 || position.step >= latest.step) return
        let expected = position.step + 1
        for (const tick of recent) {
            if (tick.step < expected || timeFault(tick, now(), 1500, true)) continue
            if (tick.step > expected) send('stream_gap', {runId: latest.runId, from: expected, to: tick.step-1})
            send('simulation_tick', tick)
            expected = tick.step + 1
        }
    }

    async function poll() {
        if (pending) return
        pending = true
        let started
        try {
            const response = await engine.get('/tick', { timeout: 400 })
            started = performance.now()
            const tick = adaptLegacy(response.data)
            if (!validate(tick) || tick.source !== 'engine') return fail('Invalid engine snapshot')
            const received = now()
            const timing = timeFault(tick, received)
            if (timing) return fail(timing)
            if (recovery && !await persist(() => recovery.sync(tick.runId))) return fail('Storage recovery pending')
            if (latest?.runId === tick.runId && tick.step > latest.step + 1) {
                // A slow poll can span several 500 ms steps. Never synthesize missing data.
                let frames
                try {
                    const params = {runId: tick.runId, after: latest.step, before: tick.step}
                    frames = (await engine.get('/internal/ticks', {params, timeout: 400})).data
                } catch { /* The cursor reports any unresolved gap below. */ }
                if (Array.isArray(frames)) {
                    for (const frame of frames.slice(-8)) {
                        if (validate(frame) && frame.source === 'engine' && frame.runId === tick.runId &&
                            frame.step > latest.step && frame.step < tick.step && !timeFault(frame, now())) {
                            await publishTick(frame, now())
                        }
                    }
                }
            }
            const expired = timeFault(tick, now())
            if (expired) return fail(expired)
            await publishTick(tick, received)
        } catch {
            fail('Engine unreachable')
        } finally {
            if (started !== undefined) processingMs = performance.now() - started
            pending = false
        }
    }

    function stale() {
        return fault || timeFault(latest, now(), 1500, true)
    }

    async function command(type, payload, actor = null) {
        const { commandId, expectedRunId } = payload ?? {}
        const reject = reason => ({ status: 'rejected', reason, commandId })
        if (typeof commandId !== 'string' || !/^[\w-]{1,80}$/.test(commandId)) return reject('Invalid command ID')
        if (stale()) return reject(fault || 'Stale engine')
        if (expectedRunId !== latest.runId || latest.runId === 'legacy') return reject('Run changed or incompatible')
        const issuedOn = latest
        const priorFailures = failures
        try {
            const { data } = await engine.post('/chaos', { type, expectedRunId, commandId }, { timeout: 1000, ...(actor ? { headers: { 'X-Gridium-Actor': actor } } : {}) })
            // A poll can lose the engine while this acknowledgement is in flight.
            if (stale() || failures !== priorFailures || timeFault(issuedOn, now(), 1500, true)) {
                return reject(fault || 'Stale engine')
            }
            if (data.status !== (type === 'reset' ? 'cleared' : 'injected') || data.event !== type
                || data.commandId !== commandId || data.runId !== expectedRunId || data.runId !== latest.runId
                || !Number.isSafeInteger(data.effectiveStep) || data.effectiveStep < 1) {
                return reject('Invalid engine acknowledgement')
            }
            const id = expectedRunId + ':command:' + commandId
            if (emitDirect && !emitted.has(id)) {
                emitted.add(id)
                if (emitted.size > 512) emitted.delete(emitted.values().next().value)
                io.emit('grid_event', { id, runId: expectedRunId, type: 'CHAOS', timestamp: now(),
                    message: `${type.replaceAll('_', ' ')} · ${data.status} for step ${data.effectiveStep}` })
            }
            return data
        } catch (error) {
            const detail = error.response?.data?.detail
            if (!error.response) fail('Engine unreachable')
            return reject(typeof detail === 'string' ? detail : 'Engine did not acknowledge command')
        }
    }

    function recordSwapEvent(fill) {
        const id = fill.runId + ':swap:' + fill.commandId
        if (swapIds.has(id)) return
        swapIds.add(id)
        const inLabel = fill.side === 'stable_to_energy'
            ? `${(fill.amountIn / 1e6).toFixed(2)} USDC → ${(fill.amountOut / 1000).toFixed(3)} kWh`
            : `${(fill.amountIn / 1000).toFixed(3)} kWh → ${(fill.amountOut / 1e6).toFixed(4)} USDC`
        io.emit('grid_event', {
            id, runId: fill.runId, type: 'SWAP', timestamp: now(),
            message: `Simulated swap · ${inLabel} (fee ${fill.feeBps} bps)`,
        })
    }

    // Most recent completed response, including validation, recovery and publication.
    function diagnostics() {
        return { processingMs, feedAgeMs: latest ? now() - Date.parse(latest.observedAt) : null }
    }

    return { poll, diagnostics, resume, command, stale, recordSwapEvent, isStorageHealthy: () => !store || storageHealthy }
}

module.exports = { stream }
