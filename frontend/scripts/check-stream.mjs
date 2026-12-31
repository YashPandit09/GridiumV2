import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { io } from 'socket.io-client'
import { complete } from '../../shared/telemetry.mjs'

const url = process.argv[2]
const day = process.argv.includes('--day')
const client = io(url, { transports: ['websocket'], reconnection: false, autoConnect: false })

async function sequence(length) {
  let last
  let count = 0
  let timer
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out waiting for ' + length + ' consecutive ticks')),
        length === 48 ? 65000 : 10000)
      client.once('connect_error', reject)
      client.once('disconnect', reject)
      client.on('simulation_tick', tick => {
        if (tick.source !== 'engine' || !tick.physicsVersion || !tick.receivedAt || !complete(tick)) {
          return reject(new Error('Invalid live tick ' + tick.eventId))
        }
        if (last && (tick.runId !== last.runId || tick.step <= last.step)) {
          return reject(new Error('Unexpected run change, duplicate or rollback'))
        }
        count = last && tick.step === last.step + 1 ? count + 1 : 1
        last = tick
        if (count === length) resolve(tick)
      })
      client.connect()
    })
  } finally {
    clearTimeout(timer)
    client.off('connect_error').off('disconnect').off('simulation_tick')
  }
}

try {
  const tick = await sequence(day ? 48 : 2)
  console.log('PASS advancing Socket.IO stream through step ' + tick.step + (day ? ' (48 consecutive)' : ''))
  if (day) {
    for (const id of [0, 14]) {
      const node = await (await fetch(url + '/node/' + id)).json()
      assert.equal(node.nodeId, id)
      assert.equal(node.eventId, tick.runId + ':' + node.step)
    }
    assert.equal((await fetch(url + '/node/15')).status, 404)
    assert.equal((await fetch(url + '/execute-trade', { method: 'POST' })).status, 501)

    const commandId = randomUUID()
    const payload = { commandId, expectedRunId: tick.runId }
    const events = []
    client.on('grid_event', event => {
      if (event.id === tick.runId + ':command:' + commandId) events.push(event)
    })
    const reset = () => client.timeout(2500).emitWithAck('chaos:reset', payload)
    const ack = await reset()
    assert.equal(ack.status, 'cleared')
    assert.equal(events.length, 1)
    client.disconnect()
    const next = await sequence(1)
    assert.equal(next.runId, tick.runId)
    assert.ok(next.step > tick.step)
    assert.deepEqual(await reset(), ack)
    assert.equal(events.length, 1)
    console.log('PASS node routes, disabled trades and single reset event across reconnect')
  }
} finally {
  client.disconnect()
}
