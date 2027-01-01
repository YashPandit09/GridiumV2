const { test } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const { startTempPostgres } = require('../db/pg_local')
const { createStore } = require('../db/store')
const { recovery } = require('../db/recovery')

test('recover a complete day plus a lost response from a pre-settlement archive', async t => {
    const pg = await startTempPostgres()
    const src = createStore(pg.connectionString)
    let dst
    t.after(async () => {
        await dst?.close()
        await src.close()
        pg.stop()
    })
    execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
        [path.join(__dirname, 'day.py'), pg.tmpRoot])
    const truth = JSON.parse(fs.readFileSync(path.join(pg.tmpRoot, 'oracle.json')))
    const { run, items, receipt } = truth
    const request = items.at(-1).request
    let latest = 47, calls = 0
    const engine = {
        get: async (_, { params: { after } }) => ({ data: {
            runId: run, seed: truth.seed, latest, items: items.slice(after, Math.min(latest, after + 10)),
        } }),
        post: async (route, body) => {
            assert.equal(route, '/swap')
            assert.deepEqual(body, request)
            calls++
            latest++
            throw new Error('Lost response after engine commit')
        },
    }
    const live = recovery(src, engine)
    await live.sync(run)
    const snapshot = path.join(pg.tmpRoot, 'rollback.dump')
    const cutoff = (await src.reconcileCounts(run)).last_sequence
    const backupAt = Date.now()
    pg.dumpCustom(pg.dbName, snapshot)
    pg.suspend()
    latest = 48
    await assert.rejects(live.trade(request, 'gateway'))
    assert.equal(calls, 0)
    pg.resume()
    await assert.rejects(live.trade(request, 'gateway'), /Lost response/)
    assert.equal((await src.pool.query('SELECT * FROM trade_intents WHERE receipt IS NULL')).rowCount, 1)
    await recovery(src, engine).sync(run)
    const before = await src.replayRun(run)
    const highWater = before.reconstructed.lastSequence
    const outage = Date.now()
    const url = pg.createDatabase('isolated')
    pg.restoreCustom('isolated', snapshot)
    dst = createStore(url)
    assert.equal((await dst.reconcileCounts(run)).last_sequence, cutoff)
    const recovered = recovery(dst, engine)
    await recovered.sync(run)
    const replay = await dst.replayRun(run)
    const state = replay.reconstructed
    assert.equal(replay.run.seed, truth.seed)
    assert.deepEqual(state, before.reconstructed)
    assert.deepEqual(replay.ticks.map(x => x.payload.nodes), items.slice(0, 48).map(i => i.tick.nodes))
    assert.deepEqual(replay.sequenceGaps, [])
    assert.deepEqual(replay.stepGaps, [])
    assert.equal(state.fillCount, truth.fills)
    assert.equal(state.finalEnergyWh, truth.energy)
    assert.equal(state.finalStableMinor, truth.stable)
    assert.deepEqual(state.wallets, truth.accounts)
    assert.equal((await dst.pool.query('SELECT * FROM trade_intents WHERE receipt IS NULL')).rowCount, 0)
    assert.deepEqual(await recovered.trade(request, 'gateway'), receipt)
    assert.equal(calls, 1)
    const recoveryMs = Date.now() - outage
    assert.ok(recoveryMs < 900000 && outage - backupAt < 300000)
    t.diagnostic(JSON.stringify({ cutoff, highWater, backupAgeMs: outage - backupAt, recoveryMs,
        ticks: state.tickCount, fills: state.fillCount, missing: highWater - state.lastSequence, calls }))
    latest = 47
    await assert.rejects(recovered.sync(run), /Missing engine history/)
})
