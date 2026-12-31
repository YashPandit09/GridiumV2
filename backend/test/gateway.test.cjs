const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const path = require('node:path')

test('gateway liveness is independent of engine availability', { timeout: 15000 }, async t => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
        env: { ...process.env, PORT: '0', GATEWAY_HOST: '127.0.0.1', AI_ENGINE_URL: 'http://127.0.0.1:0' },
        stdio: ['ignore', 'pipe', 'inherit'],
    })
    t.after(async () => {
        if (child.exitCode === null) {
            const exited = once(child, 'exit')
            child.kill()
            await exited
        }
    })
    const [banner] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) })
    const port = banner.toString().match(/listening on 127\.0\.0\.1:(\d+)/)?.[1]
    assert.ok(Number(port) > 0)
    const url = 'http://127.0.0.1:' + port
    assert.equal((await (await fetch(url + '/health')).json()).status, 'ok')
    assert.equal((await fetch(url + '/market-state')).status, 503)
    assert.equal((await fetch(url + '/api/generate-proof', { method: 'POST' })).status, 400)
})
