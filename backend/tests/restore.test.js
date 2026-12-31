// Phase 6 companion restore drill against real PostgreSQL pg_dump / pg_restore.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startTempPostgres } = require('../db/pg_local')
const { createStore } = require('../db/store')
const fixture = require('../../fixtures/tick-v1.json')

let pgInfo = null
let primaryUrl = process.env.TEST_DATABASE_URL || ''

before(async () => {
    if (!primaryUrl) {
        pgInfo = await startTempPostgres({ dbName: 'gridium_src' })
        primaryUrl = pgInfo.connectionString
    }
})

after(() => {
    if (pgInfo) pgInfo.stop()
})

test('cross-run FK enforcement, redacted exports, CSV formula safety, and pg_dump/pg_restore drill', async () => {
    const src = createStore(primaryUrl, { revision: 'phase6-drill' })
    await src.migrate()

    // Seed two runs + order/fill + event with secret-like field to confirm redaction.
    const t = Date.UTC(2026, 0, 2)
    await src.recordTick({
        ...structuredClone(fixture),
        runId: 'run-alpha', step: 1, episode: 1, episodeStep: 1, eventId: 'run-alpha:1',
        timestamp: t, observedAt: new Date(t).toISOString(), receivedAt: new Date(t).toISOString(),
        simTime: '2000-01-01T00:00:00.000Z', hour: 0, energyWh: 5000000, stableMinor: 421000000,
        energyReserve: 5000, stableReserve: 421, feeBps: 134, swapFee: 1.34,
        settlementMode: 'simulated', source: 'engine',
    })
    await src.recordOrderAndFill({
        runId: 'run-alpha', commandId: 'ord-1', side: 'stable_to_energy',
        amountIn: 10000000, minAmountOut: 114490, feeBps: 134, step: 1, nodeId: 0,
        actor: 'prosumer:0', status: 'filled',
        fill: {
            deliveryId: 'dlv-alpha-1', amountIn: 10000000, amountOut: 114490,
            feeAmount: 134000, newEnergyReserveWh: 4885510, newStableReserveMinor: 431000000,
        },
    })
    const syntheticTok = crypto.randomBytes(8).toString('hex')
    const syntheticKey = crypto.randomBytes(8).toString('hex')
    await src.recordEvent({
        eventId: 'run-alpha:audit:1', runId: 'run-alpha', step: 1,
        actor: 'auditor', source: 'gateway', type: 'EXPORT_CHECK', outcome: 'recorded',
        reason: '=SUM(1+1)',
        payload: { sessionToken: syntheticTok, privateKey: syntheticKey, note: 'ok' },
    })

    // Cross-run fill referencing run-alpha's order under run-beta must fail FK constraint.
    await src.withTx(async client => {
        await src.ensureRunTx(client, { runId: 'run-beta' })
    })
    await assert.rejects(() => src.withTx(async client => {
        await client.query(
            `INSERT INTO fills (delivery_id, run_id, command_id, amount_in, amount_out, fee_amount, new_energy_wh, new_stable_minor)
             VALUES ('dlv-bad', 'run-beta', 'ord-1', 100, 10, 1, 1000, 1000)`,
        )
    }))

    // Verify redacted JSON & CSV exports (including CSV formula neutralization).
    const jsonExp = JSON.parse((await src.exportRedacted({ runId: 'run-alpha', format: 'json' })).body)
    assert.equal(jsonExp.redacted, true)
    assert.equal(jsonExp.schemaVersion, 1)
    assert.doesNotMatch(JSON.stringify(jsonExp), new RegExp(`${syntheticTok}|${syntheticKey}`))
    const csvExp = (await src.exportRedacted({ runId: 'run-alpha', format: 'csv' })).body
    assert.match(csvExp, /'=SUM\(1\+1\)/)
    assert.doesNotMatch(csvExp, new RegExp(`${syntheticTok}|${syntheticKey}`))

    const beforeCounts = await src.reconcileCounts('run-alpha')
    await src.close()

    // Perform isolated pg_dump -Fc -> pg_restore drill (requires local PG binaries or pg_local helper).
    if (!pgInfo) {
        return
    }
    const dumpFile = path.join(os.tmpdir(), `gridium-backup-${Date.now()}.dump`)
    const restoreDb = 'gridium_restore_isolated'
    const t0 = Date.now()
    try {
        pgInfo.dumpCustom(pgInfo.dbName, dumpFile)
        assert.ok(fs.statSync(dumpFile).size > 0)
        const restoreUrl = pgInfo.createDatabase(restoreDb)
        pgInfo.restoreCustom(restoreDb, dumpFile)
        const elapsedMs = Date.now() - t0

        const dst = createStore(restoreUrl, { revision: 'phase6-drill' })
        const afterCounts = await dst.reconcileCounts('run-alpha')
        assert.deepEqual(afterCounts, beforeCounts)
        assert.equal(afterCounts.fills, 1)
        assert.equal(afterCounts.last_sequence, beforeCounts.last_sequence)
        assert.ok(elapsedMs < 15 * 60 * 1000, `Restore took ${elapsedMs}ms (> 15m RTO target)`)
        await dst.close()
    } finally {
        fs.rmSync(dumpFile, { force: true })
    }
})
