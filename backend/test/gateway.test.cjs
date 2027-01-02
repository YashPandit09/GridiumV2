const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const path = require('node:path')
const http = require('node:http')

async function startGateway(t, env) {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
        env: { ...process.env, PORT: '0', GATEWAY_HOST: '127.0.0.1', ...env },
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
    return 'http://127.0.0.1:' + port
}

test('gateway liveness is independent of engine availability', { timeout: 15000 }, async t => {
    const url = await startGateway(t, { AI_ENGINE_URL: 'http://127.0.0.1:0' })
    assert.equal((await (await fetch(url + '/health')).json()).status, 'ok')
    assert.equal((await fetch(url + '/ready')).status, 503)
    assert.equal((await fetch(url + '/auth/demo', { method: 'POST' })).status, 404)
    assert.equal((await fetch(url + '/market-state')).status, 503)
    assert.equal((await fetch(url + '/api/generate-proof', { method: 'POST' })).status, 400)
})

async function endpoint(t, label, requests) {
    const server = http.createServer((req, res) => {
        requests.push([req.method, req.url])
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ source: label, nodes: [{ source: label, nodeId: 1 }] }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
        server.close()
        server.closeAllConnections()
    })
    return 'http://127.0.0.1:' + server.address().port
}

test('only loopback engine requests bypass HTTP proxies', { timeout: 20000 }, async t => {
    const forwarded = []
    const direct = []
    const proxy = await endpoint(t, 'proxy', forwarded)
    const engine = await endpoint(t, 'engine', direct)
    const settings = {
        http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy,
        no_proxy: '', NO_PROXY: '', npm_config_no_proxy: '', npm_config_http_proxy: proxy,
    }
    const local = await startGateway(t, { ...settings, AI_ENGINE_URL: engine })
    for (const route of ['/market-state', '/node/1']) {
        const result = await fetch(local + route)
        assert.equal((await result.json()).source, 'engine')
    }
    const trade = await fetch(local + '/execute-trade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    assert.equal(trade.status, 503)
    assert.equal((await trade.json()).status, 'rejected')
    assert.equal(direct.some(([method]) => method === 'POST'), false)
    assert.deepEqual(forwarded, [])

    const remote = await startGateway(t, { ...settings, AI_ENGINE_URL: 'http://127.0.0.1.example.invalid' })
    const result = await fetch(remote + '/market-state')
    assert.equal((await result.json()).source, 'proxy')
    assert.ok(forwarded.some(([, url]) => url === 'http://127.0.0.1.example.invalid/market-state'))
})
