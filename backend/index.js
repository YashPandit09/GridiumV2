// Gridium HTTP and Socket.IO gateway for simulated settlements.
const crypto = require('node:crypto')
const express = require('express')
const http = require('http')
const path = require('path')
const fs = require('fs')
const { Server } = require('socket.io')
const cors = require('cors')
const axios = require('axios')

const { createStore, ConflictError } = require('./db/store')
const { createOutboxDispatcher } = require('./db/outbox')
const { createHistoryRouter } = require('./routes/history')
const { authorize } = require('./auth/policy')
const { DEFAULT_ALLOWED_ORIGINS, createRateLimiter, createSessionManager } = require('./auth/session')
const { createDeviceRegistry } = require('./auth/devices')

// ── Config ──────────────────────────────────────────────────────────
const PORT = process.env.PORT || 8000
const HOST = process.env.GATEWAY_HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1')
const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://127.0.0.1:8001'
const DATABASE_URL = process.env.DATABASE_URL || ''
const REQUIRE_STORAGE = process.env.REQUIRE_STORAGE === '1'
const AUTH_REQUIRED = process.env.AUTH_REQUIRED === '1'
const ENGINE_SHARED_SECRET = process.env.ENGINE_SHARED_SECRET || ''
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS
const GIT_REVISION = process.env.GRIDIUM_REVISION || 'local'
// Limit direct access to local engines. Remote configurations retain Axios proxy policy.
const engineHost = new URL(AI_ENGINE_URL).hostname
const loopback = ['localhost', 'localhost.', '[::1]'].includes(engineHost)
    || (require('node:net').isIPv4(engineHost) && engineHost.startsWith('127.'))
const external = !['127.0.0.1', 'localhost', '::1'].includes(HOST)
if (external && (!AUTH_REQUIRED || !process.env.ALLOWED_ORIGINS || !ALLOWED_ORIGINS.length ||
    ALLOWED_ORIGINS.some(x => !x.startsWith('https://')))) throw new Error('External gateway requires protected HTTPS origins')
if (AUTH_REQUIRED && (!DATABASE_URL || ENGINE_SHARED_SECRET.length < 32 || !loopback)) {
    throw new Error('Protected mode requires PostgreSQL, a private loopback engine and a service key')
}
const engine = axios.create({
    baseURL: AI_ENGINE_URL,
    ...(ENGINE_SHARED_SECRET ? { headers: { 'X-Gridium-Service-Key': ENGINE_SHARED_SECRET } } : {}),
    ...(loopback ? { proxy: false, maxRedirects: 0 } : {}),
})
// Poll twice per 500 ms simulation step to tolerate clock drift.
const POLL_INTERVAL_MS = 250


// ── Express + Socket.io Setup ───────────────────────────────────────
const app = express()
if (AUTH_REQUIRED) app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })
app.use(cors({ origin: (origin, cb) => cb(null, !origin || !AUTH_REQUIRED || ALLOWED_ORIGINS.includes(origin)) }))
app.use(express.json({ limit: '64kb' }))

// ── Static frontend (production) ────────────────────────────────────
const IS_PROD = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === 'true'
const DIST_DIR = path.join(__dirname, '..', 'frontend', 'dist')

if (IS_PROD && fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR))
    // Browser navigation and the JSON node endpoint share the same path.
    app.get('/node/:id', (req, res, next) => {
        res.vary('Accept')
        if (req.accepts(['json', 'html']) !== 'html') return next()
        res.sendFile(path.join(DIST_DIR, 'index.html'))
    })
    console.log(`  📦  Serving static frontend from ${DIST_DIR}`)
}

const server = http.createServer(app)
const io = new Server(server, {
    cors: { origin: AUTH_REQUIRED ? ALLOWED_ORIGINS : '*', methods: ['GET', 'POST'] },
    transports: ['websocket', 'polling'], maxHttpBufferSize: 16384,
})


// Load diagnostics are available only to a local parent with an IPC channel.
if (process.send) process.on('message', message => {
    if (message !== 'sampleQueues' || !process.connected) return
    const depths = Array.from(io.sockets.sockets.values(), socket => socket.conn.writeBuffer.length)
    process.send({ ...feed.diagnostics(), viewers: depths.length, queuedPackets: depths.reduce((a,b) => a+b, 0),
        maxPerViewer: Math.max(0, ...depths) })
})

let store = DATABASE_URL ? createStore(DATABASE_URL, { revision: GIT_REVISION }) : null
const { recovery, validTrade } = require('./db/recovery')
const journal = store && recovery(store, engine)
let storageFault = store ? 'Recovery pending' : ''
store?.pool.on('error', () => { storageFault = 'Connection lost' })
const { socketView, marketView } = require('./auth/views')
const actorOf = session => session ? session.role + ':' + session.userId : 'gateway'
function publish(topic, payload) {
    if (!AUTH_REQUIRED) return io.emit(topic, payload)
    for (const socket of io.sockets.sockets.values()) {
        const session = socket.data.session
        if (!sessionManager.active(session)) {
            socket.disconnect(true)
            continue
        }
        const view = socketView(session, topic, payload)
        if (view) socket.emit(topic, view)
    }
}
const outbox = store ? createOutboxDispatcher(store, publish) : null
const checkCommands = createRateLimiter({ maxRequests: 12 })
const sessionManager = createSessionManager({ allowedOrigins: ALLOWED_ORIGINS,
    ttlMs: process.env.SESSION_TTL_MS ? Number(process.env.SESSION_TTL_MS) : undefined })
const deviceRegistry = createDeviceRegistry({ store })
const checkRate = createRateLimiter({ windowMs: 60_000, maxRequests: 120 })

// Optional seed users from LAB_USERS_JSON env (disposable local test credentials only).
if (process.env.LAB_USERS_JSON) {
    try {
        for (const u of JSON.parse(process.env.LAB_USERS_JSON)) {
            sessionManager.registerUser(u)
        }
    } catch {
        throw new Error('Invalid LAB_USERS_JSON configuration')
    }
}

// Explicitly opt in only on an isolated synthetic lab. No privileged guest roles.
const demo = process.env.GRIDIUM_PUBLIC_DEMO === '1'
const demoUser = 'gridium-visitor'
const demoKey = crypto.randomBytes(32).toString('hex')
const demoRate = createRateLimiter({ maxRequests: 20 })
if (demo) {
    if (!AUTH_REQUIRED || !REQUIRE_STORAGE) throw new Error('Demo requires protected persistent storage')
    sessionManager.registerUser({ userId: demoUser, username: demoUser, password: demoKey,
        role: 'prosumer', nodeId: 14 })
}

app.post('/auth/demo', async (req, res) => {
    if (!demo) return res.sendStatus(404)
    if (!sessionManager.checkOrigin(req.headers.origin, { requirePresent: true })) return res.sendStatus(403)
    if (!demoRate('visitors')) return res.sendStatus(429)
    if (storageFault || !feed.isStorageHealthy() || feed.stale()) return res.sendStatus(503)
    res.json(await sessionManager.authenticate(demoUser, demoKey))
})

async function logAuthDenial(actor, action, reason) {
    if (!store) return
    try {
        await store.recordEvent({
            eventId: `deny:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`,
            runId: 'security-audit',
            step: 0,
            actor: actor || 'anonymous',
            source: 'gateway',
            type: 'ACCESS_DENIED',
            outcome: 'denied',
            reason,
            payload: { action },
        })
        await outbox.drainOnce()
    } catch {
        // Never leak secrets or block denial response on audit failure.
    }
}

function requireAccess(action, resourceFn = () => ({})) {
    return async (req, res, next) => {
        if (!checkRate(req.ip || 'local')) {
            await logAuthDenial('rate_limited', action, 'rate_limit_exceeded')
            return res.status(429).json({ error: 'Rate limit exceeded' })
        }
        if (!AUTH_REQUIRED) return next()
        const raw = sessionManager.extractToken(req)
        const session = await sessionManager.verifyToken(raw)
        if (!session) {
            await logAuthDenial('anonymous', action, 'missing_or_expired_session')
            return res.status(401).json({ error: 'Authentication required' })
        }
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !sessionManager.checkCsrf(req, session)) {
            await logAuthDenial(`${session.role}:${session.userId}`, action, 'csrf_or_origin_rejected')
            return res.status(403).json({ error: 'Origin or CSRF validation failed' })
        }
        const decision = authorize(session, action, resourceFn(req))
        if (!decision.allowed) {
            await logAuthDenial(`${session.role}:${session.userId}`, action, decision.reason)
            return res.status(403).json({ error: 'Forbidden', reason: decision.reason })
        }
        req.session = session
        return next()
    }
}

async function authorizeHistoryRoute(req, res, action) {
    if (!checkRate(req.ip)) { res.sendStatus(429); return false }
    if (!AUTH_REQUIRED) return true
    const session = await sessionManager.verifyToken(sessionManager.extractToken(req))
    if (!session) {
        void logAuthDenial('anonymous', action, 'missing_or_expired_session')
        res.status(401).json({ error: 'Authentication required' })
        return false
    }
    const decision = authorize(session, action)
    if (!decision.allowed) {
        void logAuthDenial(`${session.role}:${session.userId}`, action, decision.reason)
        res.status(403).json({ error: 'Forbidden', reason: decision.reason })
        return false
    }
    req.session = session
    return true
}

const feed = require('./stream').stream({ emit: publish }, engine, Date.now, {
    store, recovery: journal,
    emitDirect: !store,
    onStorageFault: reason => { storageFault = reason },
})

if (AUTH_REQUIRED) {
    io.use(async (socket, next) => {
        const origin = socket.handshake.headers?.origin
        if (!checkRate('connect:' + socket.handshake.address) || !sessionManager.checkOrigin(origin, { requirePresent: true })) {
            void logAuthDenial('anonymous', 'socket:connect', 'untrusted_origin')
            return next(new Error('untrusted_origin'))
        }
        const token = socket.handshake.auth?.token || ''
        const session = await sessionManager.verifyToken(token)
        if (!session) {
            void logAuthDenial('anonymous', 'socket:connect', 'missing_or_expired_session')
            return next(new Error('authentication_required'))
        }
        socket.data.session = session
        sessionManager.attachSocket(session.sessionId, socket)
        return next()
    })
}

const commands = ['cloud_cover', 'peak_demand', 'malicious_actor', 'delivery_fail', 'reset']
io.on('connection', socket => {
    feed.resume(socket.handshake.auth?.lastTick, (topic, data) => {
        if (!AUTH_REQUIRED) return socket.emit(topic, data)
        const session = socket.data.session
        if (!sessionManager.active(session)) return socket.disconnect(true)
        const view = socketView(session, topic, data)
        if (view) socket.emit(topic, view)
    })
    for (const type of commands) {
        socket.on('chaos:' + type, async (payload, acknowledge) => {
            if (typeof acknowledge !== 'function') return
            const session = socket.data.session
            if (AUTH_REQUIRED) {
                const action = type === 'reset' ? 'chaos:reset' : 'chaos:inject'
                if (!sessionManager.active(session)) {
                    await logAuthDenial('anonymous', action, 'expired_or_revoked_session')
                    acknowledge({ status: 'denied', reason: 'Session expired or revoked' })
                    socket.disconnect(true)
                    return
                }
                if (!checkCommands(session.sessionId) || !payload || Object.keys(payload).sort().join() !== 'commandId,expectedRunId'
                    || typeof payload.expectedRunId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(payload.expectedRunId)
                    || typeof payload.commandId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(payload.commandId)) {
                    await logAuthDenial(actorOf(session), action, 'invalid_or_rate_limited')
                    return acknowledge({ status: 'denied', reason: 'invalid_or_rate_limited' })
                }
                const decision = authorize(session, action)
                if (!decision.allowed) {
                    await logAuthDenial(`${session.role}:${session.userId}`, action, decision.reason)
                    acknowledge({ status: 'denied', reason: decision.reason })
                    return
                }
            }
            if (store && storageFault) return acknowledge({ status: 'hold' })
            const ack = await feed.command(type, payload, actorOf(session))
            if (store && ack?.runId) {
                try {
                    await journal.sync(ack.runId)
                    await outbox.drainOnce()
                } catch {
                    storageFault = 'Storage write failed'
                    return acknowledge({ status: 'unknown', commandId: ack.commandId })
                }
            }
            acknowledge(ack)
        })
    }
})

// ── REST Endpoints (optional direct access) ─────────────────────────
app.post('/auth/login', async (req, res) => {
    if (!sessionManager.checkOrigin(req.headers.origin)) return res.sendStatus(403)
    if (!checkRate(req.ip || 'local')) return res.status(429).json({ error: 'Rate limit exceeded' })
    if (!AUTH_REQUIRED) return res.sendStatus(404)
    const { username, password } = req.body || {}
    if (typeof username !== 'string' || typeof password !== 'string') { // pragma: allowlist secret
        return res.status(400).json({ error: 'Username and password required' })
    }
    const result = await sessionManager.authenticate(username, password)
    if (!result) {
        void logAuthDenial('anonymous', 'auth:login', 'invalid_credentials')
        return res.status(401).json({ error: 'Invalid credentials' })
    }
    res.json(result)
})

app.post('/auth/logout', async (req, res) => {
    const session = await sessionManager.verifyToken(sessionManager.extractToken(req))
    if (AUTH_REQUIRED && (!session || !sessionManager.checkCsrf(req, session))) return res.sendStatus(403)
    const raw = sessionManager.extractToken(req)
    if (raw) sessionManager.revokeToken(raw)
    res.json({ status: 'logged_out' })
})

app.post('/auth/sessions/:sessionId/revoke', requireAccess('session:revoke'), async (req, res) => {
    const ok = sessionManager.revokeBySessionId(req.params.sessionId)
    if (ok && store) {
        try {
            await store.recordEvent({ eventId: 'revoke:' + crypto.randomUUID(), runId: 'security-audit',
                type: 'SESSION_REVOKED', actor: actorOf(req.session) })
        } catch { return res.status(503).json({ revoked: true, audit: 'unavailable' }) }
    }
    res.json({ revoked: ok })
})

app.post('/devices/enroll', requireAccess('device:enroll'), async (req, res) => {
    try {
        const dev = await deviceRegistry.enroll(req.body || {}, actorOf(req.session))
        res.status(201).json(dev)
    } catch (err) {
        res.status(err.statusCode || 400).json({ error: 'Invalid registration or version' })
    }
})

app.post('/devices/:deviceId/revoke', requireAccess('device:revoke'), async (req, res) => {
    const ver = req.body?.registrationVersion ?? null
    try {
        if (!await deviceRegistry.revoke(req.params.deviceId, ver, actorOf(req.session))) return res.sendStatus(404)
    } catch { return res.sendStatus(503) }
    res.json({ deviceId: req.params.deviceId, status: 'revoked' })
})

if (AUTH_REQUIRED && store) require('./security/cases').mount(app, store, requireAccess,
    () => !storageFault && feed.isStorageHealthy() && !feed.stale())

require('./chain/events').mountChain(app,requireAccess)

app.post('/readings', async (req, res) => {
    if (!checkRate(req.ip || 'local')) return res.status(429).json({ error: 'Rate limit exceeded' })
    let result
    try {
        if (AUTH_REQUIRED) {
            const head = await store.pool.query('SELECT run_id FROM engine_cursor')
            if (!head.rowCount || head.rows[0].run_id !== req.body?.runId) return res.status(409).json({ reason: 'wrong_run' })
        }
        result = await deviceRegistry.ingestReading(req.body)
    } catch { return res.sendStatus(503) }
    if (!result.accepted) {
        await logAuthDenial('unverified_device', 'reading:ingest', result.reason)
        return res.status(result.status).json(result)
    }
    res.status(201).json(result)
})

app.get('/identity', requireAccess('identity:read_logs'), async (_req, res) => {
    if (!AUTH_REQUIRED) return res.sendStatus(404)
    try {
        const { items } = await store.listEvents({ runId: 'security-audit' })
        res.json({ sessions: sessionManager.list(), events: items })
    } catch { res.sendStatus(503) }
})

require('./market/breaker').mount(app,requireAccess,engine,store,journal,
    ()=>!storageFault && feed.isStorageHealthy() && !feed.stale(),actorOf,AUTH_REQUIRED)

app.use(createHistoryRouter(() => store, { authorize: authorizeHistoryRoute }))
app.get('/ready', (_req, res) => {
    const available = !feed.stale() && (!REQUIRE_STORAGE || (store && !storageFault && feed.isStorageHealthy()))
    res.status(available ? 200 : 503).json({ ready: Boolean(available) })
})

app.get('/health', (_req, res) => res.json({
    status: 'ok',
    gateway: 'AegisGrid v1',
    authRequired: AUTH_REQUIRED,
    ...(demo && { interactiveDemo: true }),
    storage: store ? (storageFault ? 'degraded' : 'postgresql') : 'unconfigured',
}))

app.get('/market-state', requireAccess('market:read'), async (_req, res) => {
    try {
        const { data } = await engine.get('/market-state', { timeout: 1000 })
        res.json(AUTH_REQUIRED ? marketView(data) : data)
    } catch {
        res.status(503).json({ error: 'AI engine offline' })
    }
})

app.post('/quote', requireAccess('quote:create'), async (req, res) => {
    try {
        const { data } = await engine.post('/quote', req.body, { timeout: 1000 })
        res.json(data)
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data)
        }
        res.status(503).json({ status: 'unavailable', error: 'AI engine offline' })
    }
})

app.post('/execute-trade', requireAccess('trade:execute', req => ({ nodeId: req.body?.nodeId })), async (req, res) => {
    if (demo && req.session?.userId === demoUser) {
        if (req.body?.side !== 'energy_to_stable' || req.body?.amountIn !== 100) return res.sendStatus(403)
        if (!demoRate('sales')) return res.sendStatus(429)
    }
    const hold = () => res.status(503).json({
        status: 'hold', reason: 'Storage recovery pending', commandId: req.body?.commandId,
    })
    if ((REQUIRE_STORAGE && !store) || (store && (!feed.isStorageHealthy() || storageFault))) return hold()
    const reason = feed.stale()
    if (reason) return res.status(503).json({ status: 'rejected', reason })
    if (store) {
        if (!validTrade(req.body) || req.body.nodeId !== (req.session?.nodeId ?? 15)) return res.sendStatus(422)
        try {
            const result = await journal.trade(req.body, actorOf(req.session), () => !AUTH_REQUIRED || sessionManager.active(req.session))
            return result.status === 'filled' ? res.json(result) : res.status(422).json({ detail: result })
        } catch (error) {
            if (error instanceof ConflictError) return res.status(409).json({ status: 'rejected', reason: error.message })
            storageFault = 'Settlement reconciliation required'
            return hold()
        }
    }
    try {
        const { data } = await engine.post('/swap', req.body, { timeout: 1500 })
        if (data?.status === 'filled') {
            feed.recordSwapEvent(data)
        }
        res.json(data)
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data)
        }
        res.status(503).json({ status: 'unknown', commandId: req.body.commandId })
    }
})

app.get('/swap/:commandId', requireAccess('order:read'), async (req, res) => {
    if (!/^[\w-]{1,80}$/.test(req.params.commandId)) return res.sendStatus(400)
    try {
        if (AUTH_REQUIRED) {
            const result = await store.pool.query(
                'SELECT request, receipt FROM trade_intents JOIN engine_cursor USING(run_id) WHERE actor=$1 AND command_id=$2',
                [actorOf(req.session), req.params.commandId])
            const row = result.rows[0]
            const ownerNode = row?.receipt?.nodeId ?? row?.request?.nodeId
            if (!row?.receipt || ownerNode !== req.session.nodeId) return res.sendStatus(404)
            return res.json(row.receipt)
        }
        const { data } = await engine.get('/swap/' + req.params.commandId, { timeout: 1000 })
        res.json(data)
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data)
        }
        res.status(503).json({ error: 'AI engine offline' })
    }
})

require('./market/terminal').mount(app,requireAccess,engine,store,()=>!feed.stale() && !storageFault)

app.get('/market-ledger', requireAccess('market:read'), async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 50)
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 200 ? rawLimit : 50
    try {
        const { data } = await engine.get('/market-ledger', { params: { limit }, timeout: 1000 })
        res.json(AUTH_REQUIRED ? { runId: data.runId, fillCount: data.fillCount, spotPrice: data.spotPrice,
            energyWh: data.energyReserveWh, stableMinor: data.stableReserveMinor } : data)
    } catch {
        res.status(503).json({ error: 'AI engine offline' })
    }
})

app.get('/policy-status', requireAccess('lab:read'), async (_req, res) => {
    try {
        const { data } = await engine.get('/policy-status', { timeout: 1000 })
        res.json(data)
    } catch {
        res.status(503).json({ error: 'Policy status unavailable' })
    }
})

app.get('/policy-comparison', requireAccess('lab:read'), async (_req, res) => {
    try {
        const { data } = await engine.get('/policy-comparison', { timeout: 1000 })
        res.json(data)
    } catch (error) {
        if (error.response) return res.status(error.response.status).json(error.response.data)
        res.status(503).json({ error: 'Policy comparison unavailable' })
    }
})

app.get('/node/:id', requireAccess('node:read', req => ({ nodeId: Number(req.params.id) })), async (req, res) => {
    if (!/^(?:[0-9]|1[0-4])$/.test(req.params.id)) return res.sendStatus(404)
    try {
        const { data } = await engine.get('/nodes', { timeout: 1000 })
        const node = data.nodes.find(n => n.nodeId === Number(req.params.id))
        if (!node) return res.sendStatus(404)
        res.json({ ...node, step: data.step, runId: data.runId, eventId: data.eventId })
    } catch {
        res.status(503).json({ error: 'AI engine offline' })
    }
})

// ── Phase 5: zk-SNARK proof generation (for addLiquidityWithProof) ───
app.post('/api/generate-proof', async (req, res) => {
    if (AUTH_REQUIRED) {
        await logAuthDenial('restricted', 'proof:create', 'unavailable_in_protected_profile')
        return res.sendStatus(403)
    }
    const { totalSolar, totalLoad } = req.body || {}
    if (!totalSolar || !totalLoad) {
        return res.status(400).json({ error: 'totalSolar and totalLoad required' })
    }
    return res.status(503).json({error:'Proof verifier disabled'})
})

// ── SPA fallback — must be LAST route ───────────────────────────────
if (IS_PROD && fs.existsSync(DIST_DIR)) {
    app.get('*', (_req, res) => {
        res.sendFile(path.join(DIST_DIR, 'index.html'))
    })
}

// ── Start ────────────────────────────────────────────────────────────
async function boot() {
    if (store) {
        try {
            await store.migrate()
            console.log('  🗄️  PostgreSQL event store ready (003_security)')
        } catch (err) {
            storageFault = err?.message || 'Storage initialization failed'
            console.error('[WARN] PostgreSQL unavailable — settlement requests on hold:', storageFault)
        }
    }
    server.listen(PORT, HOST, () => {
        console.log(`Gridium gateway listening on ${HOST}:${server.address().port}`)
        feed.poll()
        setInterval(feed.poll, POLL_INTERVAL_MS)
        if (outbox) {
            setInterval(() => {
                outbox.drainOnce().catch(() => { storageFault = 'Outbox drain failed' })
            }, 500)
        }
    })
}

boot()
