const { test } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { startTempPostgres } = require('../db/pg_local')
const { createStore } = require('../db/store')
const { recovery } = require('../db/recovery')
const { createDeviceRegistry, canonicalReadingBytes } = require('../auth/devices')
const { decide, view } = require('../security/cases')
const fixture = require('../../fixtures/tick-v1.json')

test('signed calibration fault, duplicate, restore, hold, reconciliation and redacted history', async t => {
    const pg = await startTempPostgres()
    const store = createStore(pg.connectionString)
    t.after(async () => { await store.close(); pg.stop() })
    await store.migrate()
    const runId = 'calibration', nodeId = 0, deviceId = 'roof'
    await store.recordTick({...fixture,runId,step:1,eventId:'calibration:1'})
    await store.pool.query('INSERT INTO engine_cursor(run_id) VALUES($1)',[runId])
    const devices = createDeviceRegistry({store})
    const {publicKey,privateKey} = crypto.generateKeyPairSync('ed25519')
    await devices.enroll({nodeId,deviceId,publicKeyPem:publicKey.export({format:'pem',type:'spki'})})
    function sample(sequence,generationKW) {
        const data = {schemaVersion:1,nodeId,deviceId,runId,registrationVersion:1,sequence,generationKW,
            observedAt:new Date().toISOString(),loadKW:1,socPct:50,units:{power:'kW',charge:'%'}}
        data.signatureB64 = crypto.sign(null,canonicalReadingBytes(data),privateKey).toString('base64')
        return data
    }
    const fault = sample(1,28)
    for (const code of [201,409,409]) assert.equal((await devices.ingestReading(fault)).status,code)
    const current = async db => (await db.query('SELECT * FROM incidents')).rows[0]
    const c = await current(store.pool)
    assert.equal((await store.pool.query('SELECT * FROM incidents')).rowCount,1)
    const read = async (actor,purpose='review') => view(store.pool,await current(store.pool),actor,purpose)
    const first = await read('analyst:a')
    assert.deepEqual(first.timeline,(await read('analyst:b')).timeline)
    const evidence = first.timeline[0].evidence
    const act = (action,reason) => store.withTx(db=>decide(db,c.id,
        ['hold','release'].includes(action)?'operator:o':'analyst:a',action,{reason,evidence,note:'restricted calibration notes'}))
    assert.ok(await act('investigate','Check calibration'))
    assert.ok(await act('hold','Pending verification'))
    const file = path.join(pg.tmpRoot,'case.dump')
    pg.dumpCustom(pg.dbName,file)
    const restored = createStore(pg.createDatabase('case_restore'))
    pg.restoreCustom('case_restore',file)
    try { assert.deepEqual(await current(restored.pool),await current(store.pool)) }
    finally { await restored.close() }
    const journal = recovery(store,{get:async()=>({data:{runId,latest:0,items:[]}})})
    const attempt = () => journal.trade({expectedRunId:runId,nodeId,commandId:'blocked'},'prosumer:p')
    assert.equal((await attempt()).reason,'Incident hold')
    assert.equal(await act('release','Calibration verified'),false)
    await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal((await devices.ingestReading(sample(2,3))).status,201)
    await store.pool.query("INSERT INTO trade_intents VALUES('calibration','pending','prosumer:p','{}',NULL)")
    assert.equal(await act('release','Calibration verified'),false)
    await store.pool.query("UPDATE trade_intents SET receipt='{\"status\":\"rejected\"}' WHERE command_id='pending'")
    assert.ok(await act('release','Calibration verified'))
    assert.equal((await attempt()).status,'rejected')
    assert.ok(await act('close','Sensor fault'))
    assert.ok(await act('correct','Evidence clarification'))
    const copy = await read('auditor:z','incident review')
    assert.deepEqual(copy.impact.blockedOrders,['blocked'])
    assert.deepEqual(copy.timeline.map(e=>e.action),['alert','investigate','hold','blocked','denied','follow-up','denied','release','close','correct'])
    assert.deepEqual(copy.timeline.map(e=>e.seq),(await read('analyst:b')).timeline.map(e=>e.seq))
    assert.doesNotMatch(JSON.stringify(copy),/"observed":|restricted calibration|generation_kw|signatureB64/)
    if (process.env.SAVE_CASE) fs.writeFileSync('docs/evidence/case.json',JSON.stringify(copy,null,2))
    const delayed = sample(3,2)
    delayed.observedAt = new Date(Date.now()-23000).toISOString()
    delayed.signatureB64 = crypto.sign(null,canonicalReadingBytes(delayed),privateKey).toString('base64')
    assert.equal((await devices.ingestReading(delayed)).status,201)
    const stale = (await store.pool.query("SELECT * FROM incidents WHERE state='opened'")).rows[0]
    const report = await view(store.pool,stale,'analyst:b','review')
    assert.equal(report.timeline[0].alerts[0].rule,'stale')
    for (const [action,reason] of [['investigate','Check delayed delivery'],['close','False alarm']]) {
        assert.ok(await store.withTx(db=>decide(db,stale.id,'analyst:b',action,
            {reason,note:'Planned delay',evidence:report.timeline[0].evidence})))
    }
    await store.recordOrderAndFill({runId,nodeId,commandId:'bulk',side:'energy_to_stable',
        amountIn:21000,minAmountOut:1,feeBps:100,step:1,actor:'prosumer:p',status:'filled',
        fill:{deliveryId:'bulk-delivery',amountIn:21000,amountOut:20,feeAmount:210,
            newEnergyReserveWh:1,newStableReserveMinor:1}})
    const market = (await store.pool.query("SELECT * FROM incidents WHERE device IS NULL")).rows[0]
    const review = await view(store.pool,market,'analyst:b','review')
    assert.deepEqual(review.timeline[0].alerts.map(a=>a.rule),['volume','reserves'])
})
