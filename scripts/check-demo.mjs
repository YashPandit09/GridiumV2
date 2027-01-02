// Confirm a real synthetic order in a dedicated demo. Never retry an uncertain write.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
const base = new URL(process.argv[2]).origin
const Origin = process.argv[3] || base
const headers = { Origin, 'Content-Type': 'application/json' }
async function request(path, data) {
    const response = await fetch(base + path, { method:data ? 'POST' : 'GET', headers,
        body: JSON.stringify(data), redirect:'error', signal:AbortSignal.timeout(10000) })
    assert.equal(response.ok, true, path + ' HTTP ' + response.status)
    return response.json()
}
const health = await request('/health')
assert.ok(health.authRequired && health.interactiveDemo && health.storage === 'postgresql')
assert.equal((await request('/ready')).ready, true)
const session = await request('/auth/demo', {})
assert.equal(session.role, 'prosumer')
assert.equal(session.nodeId, 14)
headers.Authorization = 'Bearer ' + session.token
headers['X-CSRF-Token'] = session.csrfToken
try {
    const tick = await request('/node/14')
    assert.equal(tick.nodeId,14)
    const terms = {side:'energy_to_stable', amountIn:100, minAmountOut:1}
    const quote = await request('/quote',terms)
    const commandId = 'demo-' + randomUUID()
    const receipt = await request('/execute-trade', {...terms, commandId, nodeId:14,
        expectedRunId:quote.runId, quoteId:quote.quoteId, step:quote.step})
    assert.equal(receipt.status, 'filled')
    assert.ok(receipt.deliveryId)
    const stored = await request('/swap/' + commandId + '?runId=' + encodeURIComponent(quote.runId))
    assert.equal(stored.deliveryId,receipt.deliveryId)
    console.log('Confirmed 100 Wh demo sale and receipt', receipt.deliveryId)
} finally {
    await request('/auth/logout', {})
}
