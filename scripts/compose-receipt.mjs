// Run only against a disposable open Compose lab.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

const [mode, file] = process.argv.slice(2)
assert.ok(['seed','restore'].includes(mode) && file)
async function request(path, body) {
    const response = await fetch('http://127.0.0.1:8000'+path, {
        method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(5000),
        headers: {'Content-Type':'application/json', Accept:'application/json'},
        body: JSON.stringify(body),
    })
    if (!response.ok) throw Error(response.status+' '+await response.text())
    return response.json()
}

const health = await request('/health')
assert.equal(health.storage, 'postgresql')
assert.equal(health.authRequired, false)
let tick
for (let i=0; i<40; i++) {
    tick = await request('/node/0').catch(()=>null)
    if (tick?.step > 0 && tick.nodeId === 0 && tick.runId) break
    await delay(250)
}
assert.ok(tick?.step > 0 && tick.nodeId === 0 && tick.runId)
if (mode === 'seed') {
    const terms = {side:'stable_to_energy', amountIn:10000000}
    for (let attempt=0; attempt<4; attempt++) {
        const quote = await request('/quote', terms)
        assert.equal(quote.runId, tick.runId)
        const order = {...terms, minAmountOut:quote.amountOut, expectedRunId:quote.runId, nodeId:15,
            commandId:'rollback-'+crypto.randomUUID(), quoteId:quote.quoteId, step:quote.step}
        try {
            const receipt = await request('/execute-trade', order)
            assert.equal(receipt.status,'filled')
            assert.ok(receipt.deliveryId)
            writeFileSync(file, JSON.stringify({order,receipt}), {flag:'wx'})
            break
        } catch (error) {
            if (attempt === 3 || !/^422 .*Quote (terms changed|expired)/.test(error.message)) throw error
        }
    }
}
const {order,receipt} = JSON.parse(readFileSync(file))
assert.equal(order.expectedRunId, tick.runId)
assert.deepEqual(await request('/execute-trade', order), receipt)
assert.equal((await request('/swap/'+order.commandId)).deliveryId, receipt.deliveryId)
console.log(JSON.stringify({mode, step:tick.step, deliveryId:receipt.deliveryId}))
