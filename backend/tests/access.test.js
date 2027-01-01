// Phase 7 end-to-end access, session revocation, Ed25519 device identity, engine isolation, and TLS rejection tests.
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const https = require('node:https')
const net = require('node:net')
const path = require('node:path')
const { io } = require('../../frontend/node_modules/socket.io-client')
const { startTempPostgres } = require('../db/pg_local')
const { createStore } = require('../db/store')
const { canonicalReadingBytes, createDeviceRegistry } = require('../auth/devices')
const { createSessionManager, hashPassword, verifyPassword } = require('../auth/session')

const root = path.resolve(__dirname, '..', '..')
let pgInfo = null
let dbUrl = process.env.TEST_DATABASE_URL || ''

before(async () => {
    if (!dbUrl) {
        pgInfo = await startTempPostgres({ dbName: 'gridium_access_test' })
        dbUrl = pgInfo.connectionString
    }
})

after(() => {
    if (pgInfo) pgInfo.stop()
})

function freePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer()
        s.once('error', reject)
        s.listen(0, '127.0.0.1', () => {
            const p = s.address().port
            s.close(() => resolve(p))
        })
    })
}

async function waitForHealth(url) {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
        try {
            const r = await fetch(url + '/health')
            if (r.ok) return
        } catch { /* retry */ }
        await new Promise(r => setTimeout(r, 150))
    }
    throw new Error(`Timed out waiting for ${url}/health`)
}

test('password hashing, session expiry, and device Ed25519 enrollment/rotation/revocation', async () => {
    const h = hashPassword('disposable-lab-pass')
    assert.equal(verifyPassword('disposable-lab-pass', h), true)
    assert.equal(verifyPassword('wrong', h), false)

    let fakeNow = Date.UTC(2026, 5, 1, 12, 0, 0)
    const mgr = createSessionManager({ ttlMs: 1000, now: () => fakeNow })
    const testPass = crypto.randomBytes(8).toString('hex')
    mgr.registerUser({ userId: 'u0', username: 'p0', password: testPass, role: 'prosumer', nodeId: 0 })
    const s = await mgr.authenticate('p0', testPass)
    assert.ok(await mgr.verifyToken(s.token))
    fakeNow += 1001
    assert.equal(await mgr.verifyToken(s.token), null)

    const store = createStore(dbUrl, { revision: 'phase7-dev' })
    await store.migrate()
    const reg = createDeviceRegistry({ store, maxAgeMs: 30_000, now: () => fakeNow })

    const { publicKey: pub1, privateKey: priv1 } = crypto.generateKeyPairSync('ed25519')
    const pub1Pem = pub1.export({ type: 'spki', format: 'pem' })
    const priv1Pem = priv1.export({ type: 'pkcs8', format: 'pem' })

    // Reject registering a private key.
    await assert.rejects(() => reg.enroll({ deviceId: 'm-0', nodeId: 0, publicKeyPem: priv1Pem }))
    await reg.enroll({ deviceId: 'm-0', registrationVersion: 1, nodeId: 0, publicKeyPem: pub1Pem })

    const sign = (priv, overrides = {}) => {
        const base = {
            schemaVersion: 1,
            deviceId: 'm-0',
            registrationVersion: 1,
            nodeId: 0,
            runId: 'run-dev-1',
            sequence: 1,
            observedAt: new Date(fakeNow).toISOString(),
            units: { power: 'kW', charge: '%' },
            generationKW: 5,
            loadKW: 1.5,
            socPct: 50,
            ...overrides,
        }
        base.signatureB64 = crypto.sign(null, canonicalReadingBytes(base), priv).toString('base64')
        return base
    }

    // Valid reading accepted once.
    const r1 = sign(priv1)
    assert.equal((await reg.ingestReading(r1)).accepted, true)
    // Duplicate sequence rejected (409).
    assert.equal((await reg.ingestReading(r1)).status, 409)
    // Stale reading rejected (422).
    assert.equal((await reg.ingestReading(sign(priv1, { sequence: 2, observedAt: new Date(fakeNow - 60_000).toISOString() }))).reason, 'stale_or_future_reading')
    // Unknown device rejected (403).
    assert.equal((await reg.ingestReading(sign(priv1, { deviceId: 'unknown', sequence: 3 }))).reason, 'unknown_device')
    // Tampered payload rejected (401).
    const tampered = { ...sign(priv1, { sequence: 4 }), loadKW: 99 }
    assert.equal((await reg.ingestReading(tampered)).reason, 'invalid_signature')
    // Revoke v1 -> rejected; enroll v2 -> accepted while v1 history stays intact.
    await reg.revoke('m-0', 1)
    await assert.rejects(reg.enroll({ deviceId: 'm-0', nodeId: 0, publicKeyPem: pub1Pem }), { statusCode: 409 })
    assert.equal((await reg.lookup('m-0', 1)).status, 'revoked')
    assert.equal((await reg.ingestReading(sign(priv1, { sequence: 5 }))).reason, 'revoked_device')
    const { publicKey: pub2, privateKey: priv2 } = crypto.generateKeyPairSync('ed25519')
    await reg.enroll({ deviceId: 'm-0', registrationVersion: 2, nodeId: 0, publicKeyPem: pub2.export({ type: 'spki', format: 'pem' }) })
    assert.equal((await reg.ingestReading(sign(priv2, { registrationVersion: 2, sequence: 6 }))).accepted, true)
    const pair = await Promise.all([1, 2].map(() => reg.ingestReading(sign(priv2, { registrationVersion: 2, sequence: 7 }))))
    assert.deepEqual(pair.map(r => r.status).sort(), [201, 409])
    const lock = await store.pool.connect()
    await lock.query('BEGIN')
    await lock.query("UPDATE devices SET status='revoked' WHERE device_id='m-0' AND registration_version=2")
    const inflight = reg.ingestReading(sign(priv2, { registrationVersion: 2, sequence: 8 }))
    await new Promise(resolve => setTimeout(resolve, 75))
    await lock.query('COMMIT')
    lock.release()
    assert.equal((await inflight).reason, 'revoked_device')
    // Ensure operational event log omitted raw private loadKW/generationKW and secrets.
    const evs = await store.listEvents({ runId: 'run-dev-1', limit: 20 })
    assert.doesNotMatch(JSON.stringify(evs), /"loadKW"|"generationKW"|PRIVATE KEY/)
    await store.close()
})

test('protected gateway + engine: two households, live socket revocation, CSRF, direct engine block, and denial audit', async () => {
    const enginePort = await freePort()
    const gwPort = await freePort()
    const sharedSecret = crypto.randomBytes(16).toString('hex')
    const p0 = crypto.randomBytes(8).toString('hex')
    const p1 = crypto.randomBytes(8).toString('hex')
    const pAdm = crypto.randomBytes(8).toString('hex')
    const pAud = crypto.randomBytes(8).toString('hex')
    const labUsers = [
        { userId: 'h0', username: 'home0', password: p0, role: 'prosumer', nodeId: 0 },
        { userId: 'h1', username: 'home1', password: p1, role: 'prosumer', nodeId: 1 },
        { userId: 'adm', username: 'admin', password: pAdm, role: 'admin' },
        { userId: 'ops', username: 'operator', password: pAud, role: 'operator' },
        { userId: 'runner', username: 'runner', password: pAud, role: 'lab_runner' },
        { userId: 'analyst', username: 'analyst', password: pAud, role: 'analyst' },
        { userId: 'aud', username: 'auditor', password: pAud, role: 'auditor' },
    ]
    const pyBin = process.platform === 'win32'
        ? path.join(root, '.venv', 'Scripts', 'python.exe')
        : path.join(root, '.venv', 'bin', 'python')
    const engineExe = require('node:fs').existsSync(pyBin) ? pyBin : 'python3'

    const engineProc = spawn(engineExe, ['ai-engine/main.py'], {
        cwd: root,
        env: { ...process.env, AI_PORT: String(enginePort), ENGINE_SHARED_SECRET: sharedSecret },
        stdio: 'ignore',
    })
    const gwProc = spawn(process.execPath, ['backend/index.js'], {
        cwd: root,
        env: {
            ...process.env,
            PORT: String(gwPort),
            AI_ENGINE_URL: `http://127.0.0.1:${enginePort}`,
            DATABASE_URL: dbUrl,
            AUTH_REQUIRED: '1',
            ENGINE_SHARED_SECRET: sharedSecret,
            LAB_USERS_JSON: JSON.stringify(labUsers),
        },
        stdio: 'ignore',
    })

    const engineUrl = `http://127.0.0.1:${enginePort}`
    const gwUrl = `http://127.0.0.1:${gwPort}`
    let sock0, sock1
    try {
        await waitForHealth(engineUrl)
        await waitForHealth(gwUrl)

        // Direct unauthenticated engine call cannot bypass policy (401).
        const directRes = await fetch(engineUrl + '/nodes')
        assert.equal(directRes.status, 401)
        const directSwap = await fetch(engineUrl + '/swap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        assert.equal(directSwap.status, 401)

        // Login both households, admin, and auditor.
        const login = async (username, password) => {
            const r = await fetch(gwUrl + '/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            })
            assert.equal(r.status, 200)
            return r.json()
        }
        const s0 = await login('home0', p0)
        const s1 = await login('home1', p1)
        const sAdm = await login('admin', pAdm)
        const sAud = await login('auditor', pAud)

        const ops = await login('operator', pAud)
        const lab = await login('runner', pAud)
        const analyst = await login('analyst', pAud)
        const request = (user, route, body) => fetch(gwUrl + route, {
            headers: { Authorization: 'Bearer ' + user.token, 'Content-Type': 'application/json',
                Origin: 'http://127.0.0.1:5173', 'X-CSRF-Token': user.csrfToken },
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        })
        assert.equal((await request(s0,'/security')).status,403)
        assert.equal((await request(sAdm,'/security')).status,403)
        assert.equal((await request(lab,'/security')).status,403)
        assert.equal((await request(s0,'/security/'+crypto.randomUUID()+'/export',{})).status,403)
        assert.equal((await request(sAdm,'/security/'+crypto.randomUUID()+'/investigate',{})).status,403)
        assert.equal((await request(sAud,'/security/'+crypto.randomUUID()+'/investigate',{})).status,403)
        assert.equal((await request(sAud,'/security/'+crypto.randomUUID()+'/hold',{})).status,403)
        assert.equal((await request(sAud,'/security/not-a-uuid/export',{})).status,400)
        assert.equal((await request(ops,'/security/'+crypto.randomUUID()+'/investigate',{})).status,403)
        assert.equal((await request(ops,'/security/'+crypto.randomUUID()+'/close',{})).status,403)
        assert.equal((await request(ops,'/security/'+crypto.randomUUID()+'/correct',{})).status,403)
        assert.equal((await request(analyst,'/security/'+crypto.randomUUID()+'/hold',{})).status,403)
        assert.equal((await request(s0,'/terminal/node/1')).status,403)
        assert.equal((await request(s0,'/terminal')).status,403)
        assert.equal((await request(ops,'/terminal/node/0')).status,403)
        assert.equal((await request(analyst,'/security/'+crypto.randomUUID()+'/release',{})).status,403)
        assert.equal((await request(sAud,'/security')).status,200)
        for (const route of ['/market-state', '/market-ledger', '/policy-status', '/storage-status', '/swap/T17']) {
            assert.equal((await fetch(gwUrl + route)).status, 401)
        }
        assert.equal((await request(ops, '/node/0')).status, 403)
        assert.equal((await request(analyst, '/market-state')).status, 403)
        assert.equal((await request(lab, '/policy-status')).status, 200)
        assert.equal((await request(s0, '/identity')).status, 403)
        assert.equal((await request(s0, '/market/pause', {})).status, 403)
        assert.equal((await request(s0, '/history/runs')).status, 403)

        // Each prosumer reads its own node, is denied the other node and admin/operator routes.
        assert.equal((await fetch(gwUrl + '/node/0', { headers: { Authorization: `Bearer ${s0.token}` } })).status, 200)
        assert.equal((await fetch(gwUrl + '/node/1', { headers: { Authorization: `Bearer ${s0.token}` } })).status, 403)
        assert.equal((await fetch(gwUrl + '/node/1', { headers: { Authorization: `Bearer ${s1.token}` } })).status, 200)
        assert.equal((await fetch(gwUrl + '/node/0', { headers: { Authorization: `Bearer ${s1.token}` } })).status, 403)
        assert.equal((await fetch(gwUrl + '/devices/enroll', {
            method: 'POST',
            headers: { Authorization: `Bearer ${s0.token}`, 'Content-Type': 'application/json' },
            body: '{}',
        })).status, 403)

        // Browser write with untrusted Origin or missing CSRF token is denied (403).
        assert.equal((await fetch(gwUrl + '/auth/sessions/nope/revoke', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${sAdm.token}`,
                Origin: 'https://evil.example',
                'X-CSRF-Token': sAdm.csrfToken,
            },
        })).status, 403)
        assert.equal((await fetch(gwUrl + '/auth/sessions/nope/revoke', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${sAdm.token}`,
                Origin: 'http://127.0.0.1:5173',
            },
        })).status, 403)

        // Open authenticated sockets for both households.
        sock0 = io(gwUrl, { transports: ['websocket'], extraHeaders: { Origin: 'http://127.0.0.1:5173' }, auth: { token: s0.token }, reconnection: false })
        sock1 = io(gwUrl, { transports: ['websocket'], extraHeaders: { Origin: 'http://127.0.0.1:5173' }, auth: { token: s1.token }, reconnection: false })
        await Promise.all([
            new Promise((resolve, reject) => { sock0.once('connect', resolve); sock0.once('connect_error', reject) }),
            new Promise((resolve, reject) => { sock1.once('connect', resolve); sock1.once('connect_error', reject) }),
        ])

        const nextFrame = sock => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('No household frame')), 8000)
            sock.once('simulation_tick', data => { clearTimeout(timer); resolve(data) })
        })
        const [first, second] = await Promise.all([nextFrame(sock0), nextFrame(sock1)])
        assert.deepEqual(first.nodes.map(n => n.nodeId), [0])
        assert.deepEqual(second.nodes.map(n => n.nodeId), [1])
        // Reconnect after the next publication. Replay must respect the new socket's role.
        sock0.disconnect()
        const following = await nextFrame(sock1)
        sock0.auth = { token: s0.token, lastTick: { runId: first.runId, step: first.step } }
        const replay = nextFrame(sock0)
        sock0.connect()
        const resumed = await replay
        assert.equal(resumed.step, first.step+1)
        assert.equal(resumed.runId, first.runId)
        assert.ok(resumed.step<=following.step)
        assert.deepEqual(resumed.nodes.map(n=>n.nodeId),[0])
        assert.equal(resumed.energyWh,undefined)
        const run = first.runId
        const terms = { side: 'energy_to_stable', amountIn: 100, minAmountOut: 0 }
        const control=(action,version)=>request(ops,'/market/'+action,{runId:run,version,reason:'Continuity drill'})
        assert.equal((await request(s0,'/market/risk')).status,403)
        assert.equal((await request(ops,'/market/risk')).status,200)
        const beforePause=await (await request(s0,'/quote',terms)).json()
        assert.equal((await control('pause',0)).status,200)
        assert.equal((await control('pause',0)).status,409)
        assert.equal((await request(s0,'/execute-trade',{...terms,nodeId:0,expectedRunId:run,
            step:beforePause.step,quoteId:beforePause.quoteId,commandId:'paused-test'})).status,422)
        assert.equal((await request(s0, '/quote', terms)).status, 409)
        const paused = await (await request(ops, '/market-state')).json()
        assert.equal(paused.paused, true)
        assert.equal(paused.nodes, undefined)
        assert.equal((await control('resume',1)).status,409)
        assert.equal((await control('recover',1)).status,200)
        assert.equal((await request(ops,'/market/resume',{})).status,400)
        assert.equal((await control('resume',2)).status,200)
        await nextFrame(sock0)
        const q = await (await request(s0, '/quote', terms)).json()
        const trade = { ...terms, commandId: 'own-trade', quoteId: q.quoteId, nodeId: 0, expectedRunId: run, step: q.step }
        assert.equal((await request(s1, '/execute-trade', trade)).status, 403)
        const notices = [[], []]
        sock0.on('grid_event', event => notices[0].push(event))
        sock1.on('grid_event', event => notices[1].push(event))
        const result = await request(s0, '/execute-trade', trade)
        assert.equal(result.status, 200, await result.clone().text())
        const fill = await result.json()
        assert.equal(fill.nodeId, 0)
        assert.equal((await (await request(s0, '/execute-trade', trade)).json()).deliveryId, fill.deliveryId)
        assert.equal((await request(s1, '/swap/own-trade')).status, 404)
        assert.equal((await request(s0, '/swap/own-trade')).status, 200)
        // Phase 8 HTTP check: rejected hold trade stays retrievable before/after release and across retry.
        const { publicKey: mPub, privateKey: mPriv } = crypto.generateKeyPairSync('ed25519')
        assert.equal((await request(sAdm, '/devices/enroll', { deviceId: 'soc-m0', nodeId: 0,
            publicKeyPem: mPub.export({ type: 'spki', format: 'pem' }) })).status, 201)
        const meterReading = (sequence, generationKW) => {
            const data = { schemaVersion: 1, deviceId: 'soc-m0', registrationVersion: 1, nodeId: 0, runId: run,
                sequence, observedAt: new Date().toISOString(), generationKW, loadKW: 1, socPct: 50,
                units: { power: 'kW', charge: '%' } }
            data.signatureB64 = crypto.sign(null, canonicalReadingBytes(data), mPriv).toString('base64')
            return fetch(gwUrl + '/readings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
        }
        assert.equal((await meterReading(1, 28)).status, 201)
        const casesRes = await (await request(analyst, '/security')).json()
        const socCase = casesRes.cases.find(c => c.run_id === run && c.device === 'soc-m0')
        assert.ok(socCase)
        const evId = socCase.timeline[0].evidence
        assert.equal((await request(analyst, '/security/' + socCase.id + '/investigate',
            { reason: 'Check calibration', evidence: evId, note: 'Investigating spike' })).status, 200)
        assert.equal((await request(ops, '/security/' + socCase.id + '/hold',
            { reason: 'Pending verification', evidence: evId, note: 'Holding node 0' })).status, 200)
        const qHold = await (await request(s0, '/quote', terms)).json()
        const heldTrade = { ...terms, commandId: 'held-trade', quoteId: qHold.quoteId, nodeId: 0, expectedRunId: run, step: qHold.step }
        const heldRes = await request(s0, '/execute-trade', heldTrade)
        assert.equal(heldRes.status, 422)
        assert.deepEqual((await heldRes.json()).detail,
            { status: 'rejected', reason: 'Incident hold', commandId: 'held-trade', runId: run, nodeId: 0 })
        const lookupHeld = await request(s0, '/swap/held-trade')
        assert.equal(lookupHeld.status, 200)
        assert.deepEqual(await lookupHeld.json(),
            { status: 'rejected', reason: 'Incident hold', commandId: 'held-trade', runId: run, nodeId: 0 })
        assert.equal((await request(s1, '/swap/held-trade')).status, 404)
        await nextFrame(sock0)
        await new Promise(resolve => setTimeout(resolve, 100))
        assert.equal((await meterReading(2, 3)).status, 201)
        const relRes = await request(ops, '/security/' + socCase.id + '/release',
            { reason: 'Calibration verified', evidence: evId, note: 'Clean reading received' })
        assert.equal(relRes.status, 200, JSON.stringify((await (await request(ops, '/security')).json()).cases.find(c => c.id === socCase.id)?.timeline.slice(-3)))
        const lookupAfter = await request(s0, '/swap/held-trade')
        assert.equal(lookupAfter.status, 200)
        assert.equal((await lookupAfter.json()).reason, 'Incident hold')
        const retryHeld = await request(s0, '/execute-trade', heldTrade)
        assert.equal(retryHeld.status, 422)
        assert.equal((await retryHeld.json()).detail.reason, 'Incident hold')
        const db = createStore(dbUrl)
        const stored = await db.replayRun(run)
        assert.ok(Number.isInteger(stored.run.seed))
        assert.equal(stored.orders.find(o => o.commandId === trade.commandId).actor, 'prosumer:h0')
        const decisions=stored.events.filter(e=>e.type==='MARKET_CONTROL' && e.actor==='operator:ops')
        assert.deepEqual(decisions.map(e=>e.payload.decision.state),['paused','recovering','normal'])
        await db.close()
        for (const route of ['/history/replay/' + run, '/history/ticks?runId=' + run, '/history/events?runId=' + run, '/history/events/?runId=' + run,
            '/history/orders?runId=' + run, '/history/export?runId=' + run, '/history/export?format=csv&runId=' + run]) {
            const audit = await request(sAud, route)
            assert.equal(audit.status, 200)
            assert.doesNotMatch(await audit.text(), /generationKW|loadKW|prosumer:h0|nodeId|wallets|own-trade/)
        }

        // Prosumer cannot invoke chaos even while connected.
        const deniedAck = await sock0.timeout(2000).emitWithAck('chaos:cloud_cover', { commandId: 'bad', expectedRunId: 'x' })
        assert.equal(deniedAck.status, 'denied')

        for (let i = 1; i <= 12; i++) {
            const ack = await sock0.timeout(3000).emitWithAck('chaos:reset', { commandId: 'denied', expectedRunId: run })
            if (i === 12) assert.equal(ack.reason, 'invalid_or_rate_limited')
        }
        // Revoke home0's session while its socket is open -> disconnected; home1 stays alive!
        const revokedEvt = new Promise(resolve => sock0.once('auth_revoked', resolve))
        const revokeRes = await fetch(gwUrl + `/auth/sessions/${s0.sessionId}/revoke`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${sAdm.token}`,
                Origin: 'http://127.0.0.1:5173',
                'X-CSRF-Token': sAdm.csrfToken,
            },
        })
        assert.equal(revokeRes.status, 200)
        assert.equal((await revokedEvt).reason, 'session_revoked')
        assert.equal((await fetch(gwUrl + '/node/0', { headers: { Authorization: `Bearer ${s0.token}` } })).status, 401)
        assert.equal((await fetch(gwUrl + '/node/1', { headers: { Authorization: `Bearer ${s1.token}` } })).status, 200)
        assert.equal(sock1.connected, true)
        assert.ok(notices[0].some(e => e.deliveryId === fill.deliveryId))
        assert.equal(notices[1].length, 0)
        assert.equal((await nextFrame(sock1)).nodes[0].nodeId, 1)
        const logs = await (await request(sAdm, '/identity')).json()
        assert.ok(logs.events.some(e => e.type === 'ACCESS_DENIED' && e.actor === 'analyst:analyst' &&
            e.payload.action === 'case:approve_release'))
        assert.ok(logs.events.some(e => e.type === 'SESSION_REVOKED' && e.actor === 'admin:adm'))

        // Auditor can read redacted security-audit denial logs with zero secrets exposed.
        const auditRes = await fetch(gwUrl + '/history/events?runId=security-audit', {
            headers: { Authorization: `Bearer ${sAud.token}` },
        })
        assert.equal(auditRes.status, 200)
        const auditBody = await auditRes.text()
        assert.match(auditBody, /ACCESS_DENIED/)
        assert.doesNotMatch(auditBody, new RegExp(`${s0.token}|${sAdm.token}|${sharedSecret}|${p0}|${pAdm}`))
    } finally {
        sock0?.disconnect()
        sock1?.disconnect()
        gwProc.kill()
        engineProc.kill()
    }
})

test('TLS client rejects an untrusted self-signed certificate by default', async () => {
    // Generation errors must fail the check.
    const { execFileSync } = require('node:child_process')
    const fs = require('node:fs')
    const os = require('node:os')
    const openssl = process.platform === 'win32' && fs.existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
        ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
        : 'openssl'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gridium-tls-'))
    const keyPath = path.join(dir, 'k.pem')
    const certPath = path.join(dir, 'c.pem')
    try {
        execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', certPath,
            '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
        const srv = https.createServer({ key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }, (_req, res) => {
            res.end('ok')
        })
        await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
        const port = srv.address().port
        try {
            await assert.rejects(
                () => require('axios').get(`https://127.0.0.1:${port}/`, { proxy: false, maxRedirects: 0 }),
                err => /DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY/.test(err.code || err.message),
            )
        } finally {
            srv.close()
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('a passive socket expires without sending another command', async () => {
    const mgr = createSessionManager({ ttlMs: 150 })
    const password = crypto.randomUUID()
    mgr.registerUser({ userId: 'test', username: 'test', role: 'auditor', password })
    const session = await mgr.authenticate('test', password)
    let disconnected = false
    const socket = new (require('node:events').EventEmitter)()
    socket.disconnect = () => { disconnected = true }
    mgr.attachSocket(session.sessionId, socket)
    await new Promise(resolve => setTimeout(resolve, 275))
    assert.equal(disconnected, true)
    assert.equal(await mgr.verifyToken(session.token), null)
})
