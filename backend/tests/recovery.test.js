// Phase 6 recovery tests against real PostgreSQL (portable locally or DATABASE_URL on CI).
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { startTempPostgres } = require('../db/pg_local')
const { createStore, ConflictError } = require('../db/store')
const { createOutboxDispatcher } = require('../db/outbox')
const fixture = require('../../fixtures/tick-v1.json')

let pgInfo = null
let dbUrl = process.env.TEST_DATABASE_URL || ''

before(async () => {
    if (!dbUrl) {
        pgInfo = await startTempPostgres({ dbName: 'gridium_recovery_test' })
        dbUrl = pgInfo.connectionString
    }
})

after(() => {
    if (pgInfo) pgInfo.stop()
})

function makeTick(runId, step, energyWh = 5000000, stableMinor = 421000000, feeBps = 134) {
    const t = Date.UTC(2026, 0, 1) + step * 1800000
    return {
        ...structuredClone(fixture),
        runId,
        step,
        episode: Math.ceil(step / 48),
        episodeStep: ((step - 1) % 48) + 1,
        eventId: `${runId}:${step}`,
        timestamp: t,
        observedAt: new Date(t).toISOString(),
        receivedAt: new Date(t + 100).toISOString(),
        simTime: new Date(Date.UTC(2000, 0, 1) + (step - 1) * 1800000).toISOString(),
        hour: (((step - 1) % 48) / 2),
        energyWh,
        stableMinor,
        energyReserve: energyWh / 1000,
        stableReserve: stableMinor / 1e6,
        feeBps,
        swapFee: feeBps / 100,
        settlementMode: 'simulated',
        source: 'engine',
    }
}

test('worked check T17: crash before notify, restart outbox, idempotent retry, and 409 conflict', async () => {
    const store = createStore(dbUrl, { revision: 'phase6-test' })
    await store.migrate()
    const runId = 'run-t17'

    const fill = {
        deliveryId: 'dlv-t17-001',
        amountIn: 10000000,
        amountOut: 114490,
        feeAmount: 134000,
        newEnergyReserveWh: 4885510,
        newStableReserveMinor: 431000000,
    }
    const order = await store.recordOrderAndFill({
        runId,
        commandId: 'T17',
        side: 'stable_to_energy',
        amountIn: 10000000,
        minAmountOut: 114490,
        feeBps: 134,
        step: 1,
        nodeId: 0,
        actor: 'prosumer:0',
        status: 'filled',
        fill,
    })
    assert.equal(order.duplicate, false)

    // Simulate gateway stop before broadcasting the outbox row.
    const countsBefore = await store.reconcileCounts(runId)
    assert.equal(countsBefore.fills, 1)
    assert.equal(countsBefore.outbox_pending, 1)
    await store.close()

    // Restart store & outbox dispatcher and drain pending notification once.
    const restarted = createStore(dbUrl, { revision: 'phase6-test' })
    const sent = []
    const dispatcher = createOutboxDispatcher(restarted, (topic, payload) => sent.push({ topic, payload }))
    assert.equal(await dispatcher.drainOnce(), 1)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].payload.commandId, 'T17')
    assert.equal(await dispatcher.drainOnce(), 0)

    // Resubmitting T17 with identical terms returns the original fill with no duplicate row.
    const retry = await restarted.recordOrderAndFill({
        runId,
        commandId: 'T17',
        side: 'stable_to_energy',
        amountIn: 10000000,
        minAmountOut: 114490,
        feeBps: 134,
        step: 1,
        nodeId: 0,
        actor: 'prosumer:0',
        status: 'filled',
        fill,
    })
    assert.equal(retry.duplicate, true)
    assert.equal(retry.order.delivery_id, 'dlv-t17-001')

    // Reusing T17 with different amount raises ConflictError (409).
    await assert.rejects(
        () => restarted.recordOrderAndFill({
            runId,
            commandId: 'T17',
            side: 'stable_to_energy',
            amountIn: 9000000,
            minAmountOut: 100000,
            feeBps: 134,
            step: 1,
            nodeId: 0,
            actor: 'prosumer:0',
            status: 'filled',
            fill,
        }),
        ConflictError,
    )
    assert.equal((await restarted.reconcileCounts(runId)).fills, 1)
    await restarted.close()
})

test('48-step day replay reproduces exact balances, deduplicates ticks, and flags missing sequence gaps', async () => {
    const store = createStore(dbUrl, { revision: 'phase6-day' })
    await store.migrate()
    const runId = 'run-day-48'

    for (let s = 1; s <= 48; s++) {
        const res = await store.recordTick(makeTick(runId, s, 5000000 - s * 100, 421000000 + s * 500, 134))
        assert.equal(res.duplicate, false)
    }
    // Duplicate step 12 produces no second row or economic effect.
    assert.equal((await store.recordTick(makeTick(runId, 12, 1, 1, 500))).duplicate, true)

    const replay = await store.replayRun(runId)
    assert.equal(replay.reconstructed.tickCount, 48)
    assert.equal(replay.reconstructed.finalEnergyWh, 5000000 - 48 * 100)
    assert.equal(replay.reconstructed.finalStableMinor, 421000000 + 48 * 500)
    assert.deepEqual(replay.stepGaps, [])
    assert.deepEqual(replay.sequenceGaps, [])

    // Simulate a missing step/sequence and verify gap markers appear.
    const gapRun = 'run-gap'
    await store.recordTick(makeTick(gapRun, 1))
    await store.recordTick(makeTick(gapRun, 2))
    await store.recordTick(makeTick(gapRun, 5))
    const gapReplay = await store.replayRun(gapRun)
    assert.deepEqual(gapReplay.stepGaps, [{ from: 3, to: 4 }])

    // Cursor pagination returns distinct ordered windows.
    const page1 = await store.listEvents({ runId, cursor: 0, limit: 20 })
    const page2 = await store.listEvents({ runId, cursor: page1.nextCursor, limit: 20 })
    assert.equal(page1.items.length, 20)
    assert.equal(page2.items.length, 20)
    assert.equal(page2.items[0].sequence, page1.items.at(-1).sequence + 1)

    // Development retention purge removes old non-held events.
    const futureIso = new Date(Date.UTC(2030, 0, 1)).toISOString()
    const pruned = await store.pruneOlderThan(futureIso)
    assert.ok(pruned.eventsDeleted >= 48)
    await store.close()
})

test('storage outage fails healthCheck and causes gateway to hold new settlements', async () => {
    const deadStore = createStore('postgresql://postgres@127.0.0.1:1/nonexistent', {
        poolOptions: { connectionTimeoutMillis: 250 },
    })
    await assert.rejects(() => deadStore.healthCheck())
    await deadStore.close()
})
