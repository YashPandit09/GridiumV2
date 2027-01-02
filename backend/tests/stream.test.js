const { test } = require('node:test')
const assert = require('node:assert/strict')
const Ajv = require('ajv')
const addFormats = require('ajv-formats')
const { stream } = require('../stream')
const { complete, cursor, healthyCount } = require('../../shared/telemetry.mjs')
const schema = require('../../schemas/tick.v1.json')
const fixture = require('../../fixtures/tick-v1.json')
const validateSchema = addFormats(new Ajv()).compile(schema)

function sample(step, runId = 'lab') {
    return { ...structuredClone(fixture), timestamp: 100000, observedAt: new Date(100000).toISOString(),
        runId, step, eventId: runId + ':' + step,
        episode: Math.ceil(step / 48), episodeStep: (step - 1) % 48 + 1 }
}

function setup() {
    const sent = []
    let now = 100000
    let current
    const engine = { get: async () => ({ data: current }) }
    const api = stream({ emit: (...args) => sent.push(args) }, engine, () => now)
    return {
        engine, api, advance: ms => { now += ms },
        poll: tick => { current = tick; return api.poll() },
        events: name => sent.filter(([kind]) => kind === name).map(([, data]) => data),
    }
}

function atTime(step, timestamp) {
    return { ...sample(step), timestamp, observedAt: new Date(timestamp).toISOString() }
}

test('old, expired and future observations cannot advance the cursor or authorize a command', async () => {
    const lab = setup()
    const payload = { commandId: 'clock', expectedRunId: 'lab' }
    let posts = 0
    lab.engine.post = async () => { posts++ }
    for (const timestamp of [40000, 98500, 100001]) {
        await lab.poll(atTime(20, timestamp))
        assert.equal((await lab.api.command('reset', payload)).status, 'rejected')
    }
    assert.equal(lab.events('simulation_tick').length, 0)
    assert.match(lab.events('feed_status').at(-1).reason, /clock/i)
    await lab.poll(atTime(20, 98501))
    assert.equal(lab.events('simulation_tick').length, 1)
    lab.advance(1)
    assert.equal((await lab.api.command('reset', payload)).status, 'rejected')
    assert.equal(posts, 0)
    await lab.poll(atTime(21, 100001))
    assert.equal(lab.events('simulation_tick').length, 2)
})

test('an in-flight command cannot outlive the observation on which it was issued', async () => {
    const lab = setup()
    await lab.poll(atTime(30, 98600))
    const payload = { commandId: 'aged', expectedRunId: 'lab' }
    lab.engine.post = async () => {
        lab.advance(100)
        return { data: { status: 'cleared', event: 'reset', commandId: 'aged', runId: 'lab', effectiveStep: 31 } }
    }
    assert.equal((await lab.api.command('reset', payload)).status, 'rejected')
    assert.equal(lab.events('grid_event').length, 0)
})

test('versioned clock and slash payloads must describe the same step and household', () => {
    const tick = { ...sample(49), physicsVersion: '3.1', simTime: '2000-01-02T00:00:00.000Z', hour: 0 }
    assert.equal(complete(tick), true)
    assert.equal(complete({ ...tick, hour: 1 }), false)
    assert.equal(complete({ ...tick, simTime: '2000-01-01T00:00:00.000Z' }), false)
    for (const bad of [null, { node: '0xNode_15', penalty_usdc: 2 }, { node: '0xNode_0', penalty_usdc: -1 }]) {
        assert.equal(complete({ ...tick, events: [bad], slashEvents: [bad] }), false)
    }
})

test('late acknowledgement after failed poll cannot signal success', async () => {
    const lab = setup()
    await lab.poll(sample(10))
    let unblock
    lab.engine.post = () => new Promise(resolve => { unblock = resolve })
    const reply = lab.api.command('cloud_cover', { commandId: 'late', expectedRunId: 'lab' })
    await lab.poll(null)
    await lab.poll(sample(11))  // recovery cannot revive the old request
    unblock({ data: { event: 'cloud_cover', commandId: 'late', status: 'injected', runId: 'lab', effectiveStep: 11 } })
    assert.equal((await reply).status, 'rejected')
    assert.equal(lab.events('grid_event').length, 0)
})

test('fixture conforms to tick v1 schema and semantic checks', () => {
    assert.equal(validateSchema(fixture), true, JSON.stringify(validateSchema.errors))
    assert.equal(complete(fixture), true)
    assert.equal(fixture.episode, 1)
    assert.equal(fixture.episodeStep, 24)
    assert.equal(fixture.nodes.length, 15)
    assert.equal(new Set(fixture.nodes.map(n => n.nodeId)).size, 15)
})

test('19,20,20,22,21 reports the gap once and never rolls back', async () => {
    const lab = setup()
    for (const step of [19,20,20,22,21]) {
        const tick = sample(step)
        if (step === 20) tick.events = tick.slashEvents = [{ node: '0xNode_0', penalty_usdc: 12 }]
        await lab.poll(tick)
    }
    assert.deepEqual(lab.events('simulation_tick').map(t => t.step), [19,20,22])
    assert.deepEqual(lab.events('stream_gap'), [{ runId: 'lab', from: 21, to: 21 }])
    assert.equal(lab.events('grid_event').length, 1)
    assert.equal(lab.events('simulation_tick')[0].receivedAt, '1970-01-01T00:01:40.000Z')
    await lab.poll(sample(1, 'next'))
    await lab.poll(sample(23))
    assert.equal(lab.events('simulation_tick').at(-1).runId, 'next')
})

test('reject missing values, inconsistent identity, impossible ranges and bad totals', async () => {
    const lab = setup()
    await lab.poll(sample(24))
    for (const corrupt of [
        t => t.nodes.pop(), t => { t.nodes[0] = t.nodes[1] },
        t => { t.eventId = 'conflict' }, t => { t.episode = 5 },
        t => { t.generation++ }, t => { t.stableMinor = -1 },
        t => { t.nodes[0].socPct = null }, t => { t.nodes[0].socPct = 101 },
        t => { t.units.power = 'W' }, t => { t.feeBps++ },
    ]) {
        const bad = sample(25)
        corrupt(bad)
        assert.equal(complete(bad), false)
        await lab.poll(bad)
    }
    assert.deepEqual(lab.events('simulation_tick').map(t => t.step), [24])
    const empty = sample(26)
    empty.nodes.forEach(n => { n.socPct = n.battery_soc = 0 })
    empty.batterySoc = 0
    assert.ok(complete(empty))
    assert.equal(healthyCount(empty.nodes), 0)
})

test('legacy node aliases remain readable, empty inventories do not', async () => {
    const lab = setup()
    const raw = sample(1)
    for (const key of ['runId','eventId','schemaVersion']) delete raw[key]
    raw.nodes = raw.nodes.map(({ id, current_gen, current_load, battery_soc }) =>
        ({ id, current_gen, current_load, battery_soc }))
    await lab.poll(raw)
    assert.equal(lab.events('simulation_tick')[0].nodes[0].nodeId, 0)
    await lab.poll({ ...raw, step: 2, nodes: [] })
    assert.equal(lab.events('simulation_tick').length, 1)
})

test('commands require a fresh matching engine and a valid acknowledgement', async () => {
    const lab = setup()
    const request = { commandId: 'request-1', expectedRunId: 'lab' }
    const send = () => lab.api.command('cloud_cover', request)
    assert.equal((await send()).status, 'rejected')
    await lab.poll(sample(19))
    lab.engine.post = async () => ({ data: { status: 'injected' } })
    assert.equal((await send()).status, 'rejected')
    lab.engine.post = async () => { throw new Error('offline') }
    assert.equal((await send()).status, 'rejected')
    assert.equal(lab.events('grid_event').length, 0)
    await lab.poll(sample(20))
    const data = { event: 'cloud_cover', status: 'injected', runId: 'lab', effectiveStep: 21, commandId: 'request-1' }
    lab.engine.post = async () => ({ data })
    assert.deepEqual(await send(), data)
    assert.deepEqual(await send(), data)
    lab.advance(1500)
    assert.equal((await send()).status, 'rejected')
    assert.equal(lab.events('grid_event').length, 1)
    await lab.poll(atTime(21, 101500))
    const resetReq = { commandId: 'reset-1', expectedRunId: 'lab' }
    lab.engine.post = async () => ({ data: { event: 'cloud_cover', status: 'cleared', runId: 'lab', effectiveStep: 22, commandId: 'reset-1' } })
    assert.equal((await lab.api.command('reset', resetReq)).status, 'rejected')
    const resetAck = { event: 'reset', status: 'cleared', runId: 'lab', effectiveStep: 22, commandId: 'reset-1' }
    lab.engine.post = async () => ({ data: resetAck })
    assert.deepEqual(await lab.api.command('reset', resetReq), resetAck)
    assert.deepEqual(await lab.api.command('reset', resetReq), resetAck)
    assert.equal(lab.events('grid_event').length, 2)
})

test('consumer isolates sources and run changes', () => {
    const accept = cursor()
    assert.ok(accept(sample(20)).reset)
    assert.equal(accept(sample(20)).accepted, false)
    assert.equal(accept(sample(22)).gap, 1)
    assert.ok(accept({ ...sample(1), source: 'mock' }).reset)
    assert.ok(accept(sample(1, 'other')).reset)
})

test('shared integer quote helper matches all Phase 4 fixture cases and bounds', () => {
    const { quoteSwapInt } = require('../../shared/market.mjs')
    const quotes = require('../../fixtures/quotes.json')
    for (const c of quotes.cases) {
        const q = quoteSwapInt({
            energyReserveWh: c.energyReserveWh,
            stableReserveMinor: c.stableReserveMinor,
            side: c.side,
            amountIn: c.amountIn,
            feeBps: c.feeBps,
        })
        assert.equal(q.ok, true, c.name)
        assert.equal(q.feeAmount, String(c.expected.feeAmount), `${c.name} feeAmount`)
        assert.equal(q.netAmountIn, String(c.expected.netAmountIn), `${c.name} netAmountIn`)
        assert.equal(q.amountOut, String(c.expected.amountOut), `${c.name} amountOut`)
    }
    assert.equal(quoteSwapInt({ energyReserveWh: 5000000, stableReserveMinor: 421000000, side: 'stable_to_energy', amountIn: 10000000, feeBps: 9 }).ok, false)
    assert.equal(quoteSwapInt({ energyReserveWh: 5000000, stableReserveMinor: 421000000, side: 'stable_to_energy', amountIn: 10000000, feeBps: 501 }).ok, false)
    assert.equal(quoteSwapInt({ energyReserveWh: 5000000, stableReserveMinor: 421000000, side: 'stable_to_energy', amountIn: 0, feeBps: 134 }).ok, false)
    assert.equal(quoteSwapInt({ energyReserveWh: 5000000, stableReserveMinor: 421000000, side: 'stable_to_energy', amountIn: 10, feeBps: 134 }).ok, false)
    assert.equal(quoteSwapInt({ energyReserveWh: 5000000, stableReserveMinor: 421000000, side: 'invalid', amountIn: 10000000, feeBps: 134 }).ok, false)
})

test('recordSwapEvent deduplicates simulated swap events per run and command', () => {
    const lab = setup()
    const fill = {
        runId: 'lab', commandId: 'swap-1', side: 'stable_to_energy',
        amountIn: 10000000, amountOut: 114490, feeBps: 134,
    }
    lab.api.recordSwapEvent(fill)
    lab.api.recordSwapEvent(fill)
    for (let i = 2; i <= 600; i++) lab.api.recordSwapEvent({ ...fill, commandId: 'swap-' + i })
    lab.api.recordSwapEvent(fill)
    const events = lab.events('grid_event')
    assert.equal(events.length, 600)
    assert.equal(events[0].id, 'lab:swap:swap-1')
    assert.equal(events[0].type, 'SWAP')
    assert.match(events[0].message, /10\.00 USDC → 114\.490 kWh \(fee 134 bps\)/)
})

test('a skipped poll recovers real frames exactly once and resume respects the last accepted step', async () => {
    const lab=setup()
    await lab.poll(sample(19))
    lab.engine.get=async (path,{params})=>{
        if(path==='/tick') return {data:sample(22)}
        assert.deepEqual(params,{runId:'lab',after:19,before:22})
        return {data:[sample(20),sample(20),sample(21,'foreign'),sample(21),sample(23)]}
    }
    await lab.api.poll()
    await lab.api.poll()
    assert.deepEqual(lab.events('simulation_tick').map(t=>t.step),[19,20,21,22])
    assert.deepEqual(lab.events('stream_gap'),[])
    const resumed=[]
    const send=(topic,t)=>resumed.push([topic,t.step])
    for(const position of [{runId:'foreign',step:19},{runId:'lab',step:22},{runId:'lab',step:'19'}])
        lab.api.resume(position,send)
    assert.deepEqual(resumed,[])
    lab.api.resume({runId:'lab',step:20},send)
    assert.deepEqual(resumed,[['simulation_tick',21],['simulation_tick',22]])
    lab.advance(1500)
    lab.api.resume({runId:'lab',step:20},send)
    assert.equal(resumed.length,2)
})

test('a recent cached tick cannot revive a disconnected feed', async () => {
    const lab=setup()
    await lab.poll(sample(3))
    lab.engine.get=async()=>{throw Error('offline')}
    await lab.api.poll()
    lab.api.resume({runId:'lab',step:2},()=>assert.fail('published during outage'))
})

test('private load diagnostics keep aging the last valid observation through an outage', async () => {
    const lab = setup()
    assert.deepEqual(lab.api.diagnostics(), { processingMs: null, feedAgeMs: null })
    await lab.poll(sample(1))
    lab.advance(250)
    const stats = lab.api.diagnostics()
    assert.equal(stats.feedAgeMs, 250)
    assert.ok(Number.isFinite(stats.processingMs) && stats.processingMs >= 0)
    lab.engine.get = async () => { throw Error('offline') }
    await lab.api.poll()
    lab.advance(1500)
    assert.deepEqual(lab.api.diagnostics(), { ...stats, feedAgeMs: 1750 })
})
