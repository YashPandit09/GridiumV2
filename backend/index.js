// Gridium HTTP and Socket.IO gateway. Settlement remains unavailable.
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
const engine = axios.create({
    baseURL: AI_ENGINE_URL,
    ...(ENGINE_SHARED_SECRET ? { headers: { 'X-Gridium-Service-Key': ENGINE_SHARED_SECRET } } : {}),
    ...(loopback ? { proxy: false, maxRedirects: 0 } : {}),
})
// Poll twice per 500 ms simulation step to tolerate clock drift.
const POLL_INTERVAL_MS = 250


// ── Express + Socket.io Setup ───────────────────────────────────────
const app = express()
app.use(cors({ origin: (origin, cb) => cb(null, !origin || !AUTH_REQUIRED || ALLOWED_ORIGINS.includes(origin)) }))
app.use(express.json({ limit: '64kb' }))

// ── Static frontend (production) ────────────────────────────────────
const IS_PROD = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === 'true'
const DIST_DIR = path.join(__dirname, '..', 'frontend', 'dist')

if (IS_PROD && fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR))
    console.log(`  📦  Serving static frontend from ${DIST_DIR}`)
}

const server = http.createServer(app)
const io = new Server(server, {
    cors: { origin: AUTH_REQUIRED ? ALLOWED_ORIGINS : '*', methods: ['GET', 'POST'] },
    transports: ['websocket', 'polling'],
})


let store = DATABASE_URL ? createStore(DATABASE_URL, { revision: GIT_REVISION }) : null
let storageFault = ''
const outbox = store ? createOutboxDispatcher(store, (topic, payload) => io.emit(topic, payload)) : null
const sessionManager = createSessionManager({ allowedOrigins: ALLOWED_ORIGINS })
const deviceRegistry = createDeviceRegistry({ store })
const checkRate = createRateLimiter({ windowMs: 60_000, maxRequests: 120 })

// Optional seed users from LAB_USERS_JSON env (disposable local test credentials only).
if (process.env.LAB_USERS_JSON) {
    try {
        for (const u of JSON.parse(process.env.LAB_USERS_JSON)) {
            sessionManager.registerUser(u)
        }
    } catch {
        console.error('[AUTH] Invalid LAB_USERS_JSON configuration; ignoring.')
    }
}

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
        const session = sessionManager.verifyToken(raw)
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

function authorizeHistoryRoute(req, res, action) {
    if (!AUTH_REQUIRED) return true
    const session = sessionManager.verifyToken(sessionManager.extractToken(req))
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
    return true
}

const feed = require('./stream').stream(io, engine, Date.now, {
    store,
    emitDirect: !store,
    onStorageFault: reason => { storageFault = reason },
})

if (AUTH_REQUIRED) {
    io.use((socket, next) => {
        const origin = socket.handshake.headers?.origin
        if (!sessionManager.checkOrigin(origin)) {
            void logAuthDenial('anonymous', 'socket:connect', 'untrusted_origin')
            return next(new Error('untrusted_origin'))
        }
        const token = socket.handshake.auth?.token || ''
        const session = sessionManager.verifyToken(token)
        if (!session) {
            void logAuthDenial('anonymous', 'socket:connect', 'missing_or_expired_session')
            return next(new Error('authentication_required'))
        }
        socket.data.sessionId = session.sessionId
        socket.data.token = token
        sessionManager.attachSocket(session.sessionId, socket)
        return next()
    })
}

const commands = ['cloud_cover', 'peak_demand', 'malicious_actor', 'delivery_fail', 'reset']
io.on('connection', socket => {
    for (const type of commands) {
        socket.on('chaos:' + type, async (payload, acknowledge) => {
            if (typeof acknowledge !== 'function') return
            if (AUTH_REQUIRED) {
                const session = sessionManager.verifyToken(socket.data.token)
                const action = type === 'reset' ? 'chaos:reset' : 'chaos:inject'
                if (!session) {
                    await logAuthDenial('anonymous', action, 'expired_or_revoked_session')
                    acknowledge({ status: 'denied', reason: 'Session expired or revoked' })
                    socket.disconnect(true)
                    return
                }
                const decision = authorize(session, action)
                if (!decision.allowed) {
                    await logAuthDenial(`${session.role}:${session.userId}`, action, decision.reason)
                    acknowledge({ status: 'denied', reason: decision.reason })
                    return
                }
            }
            const ack = await feed.command(type, payload)
            if (store && ack?.runId) {
                try {
                    await store.recordEvent({
                        eventId: `${ack.runId}:command:${ack.commandId || Date.now()}`,
                        runId: ack.runId,
                        step: ack.effectiveStep || 0,
                        actor: socket.data.sessionId ? `session:${socket.data.sessionId.slice(0, 8)}` : 'operator',
                        source: 'operator',
                        correlationId: ack.commandId || type,
                        type: 'CHAOS',
                        outcome: ack.status === 'cleared' ? 'cleared' : ack.status === 'injected' ? 'injected' : 'rejected',
                        reason: ack.reason || null,
                        payload: { command: type, effectiveStep: ack.effectiveStep || null },
                    })
                    await outbox.drainOnce()
                } catch {
                    storageFault = 'Storage write failed'
                }
            }
            acknowledge(ack)
        })
    }
})

// ── REST Endpoints (optional direct access) ─────────────────────────
app.post('/auth/login', (req, res) => {
    if (!checkRate(req.ip || 'local')) return res.status(429).json({ error: 'Rate limit exceeded' })
    const { username, password } = req.body || {}
    if (typeof username !== 'string' || typeof password !== 'string') { // pragma: allowlist secret
        return res.status(400).json({ error: 'Username and password required' })
    }
    const result = sessionManager.authenticate(username, password)
    if (!result) {
        void logAuthDenial(`user:${username.slice(0, 32)}`, 'auth:login', 'invalid_credentials')
        return res.status(401).json({ error: 'Invalid credentials' })
    }
    res.json(result)
})

app.post('/auth/logout', (req, res) => {
    const raw = sessionManager.extractToken(req)
    if (raw) sessionManager.revokeToken(raw)
    res.json({ status: 'logged_out' })
})

app.post('/auth/sessions/:sessionId/revoke', requireAccess('session:revoke'), (req, res) => {
    const ok = sessionManager.revokeBySessionId(req.params.sessionId)
    res.json({ revoked: ok })
})

app.post('/devices/enroll', requireAccess('device:enroll'), async (req, res) => {
    try {
        const dev = await deviceRegistry.enroll(req.body || {})
        res.status(201).json(dev)
    } catch (err) {
        res.status(400).json({ error: err.message })
    }
})

app.post('/devices/:deviceId/revoke', requireAccess('device:revoke'), async (req, res) => {
    const ver = req.body?.registrationVersion ?? null
    await deviceRegistry.revoke(req.params.deviceId, ver)
    res.json({ deviceId: req.params.deviceId, status: 'revoked' })
})

app.post('/readings', async (req, res) => {
    if (!checkRate(req.ip || 'local')) return res.status(429).json({ error: 'Rate limit exceeded' })
    const result = await deviceRegistry.ingestReading(req.body)
    if (!result.accepted) {
        await logAuthDenial(`device:${req.body?.deviceId || 'unknown'}`, 'reading:ingest', result.reason)
        return res.status(result.status).json(result)
    }
    res.status(201).json(result)
})

app.use(createHistoryRouter(() => store, { authorize: authorizeHistoryRoute }))
app.get('/health', (_req, res) => res.json({
    status: 'ok',
    gateway: 'AegisGrid v1',
    authRequired: AUTH_REQUIRED,
    storage: store ? (storageFault ? 'degraded' : 'postgresql') : 'unconfigured',
}))

app.get('/market-state', async (_req, res) => {
    try {
        const { data } = await engine.get('/market-state', { timeout: 1000 })
        res.json(data)
    } catch {
        res.status(503).json({ error: 'AI engine offline' })
    }
})

app.post('/quote', async (req, res) => {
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
    const reason = feed.stale()
    if (reason) {
        return res.status(503).json({ status: 'rejected', reason })
    }
    if ((REQUIRE_STORAGE && !store) || (store && (!feed.isStorageHealthy() || storageFault))) {
        return res.status(503).json({
            status: 'hold',
            reason: 'Event storage unavailable; new settlement requests are on hold',
            commandId: req.body?.commandId,
        })
    }
    if (store) {
        try {
            await store.healthCheck()
            storageFault = ''
        } catch {
            storageFault = 'Storage unreachable'
            return res.status(503).json({
                status: 'hold',
                reason: 'Event storage unavailable; new settlement requests are on hold',
                commandId: req.body?.commandId,
            })
        }
    }
    try {
        const { data } = await engine.post('/swap', req.body, { timeout: 1500 })
        if (store && data?.runId && data?.commandId) {
            try {
                await store.recordOrderAndFill({
                    runId: data.runId,
                    commandId: data.commandId,
                    termsDigest: data.termsDigest || null,
                    side: data.side || req.body?.side,
                    amountIn: data.amountIn ?? req.body?.amountIn,
                    minAmountOut: data.minAmountOut ?? req.body?.minAmountOut ?? 0,
                    feeBps: data.feeBps ?? 134,
                    step: data.step ?? req.body?.step ?? 0,
                    nodeId: data.nodeId ?? req.body?.nodeId ?? null,
                    quoteId: data.quoteId ?? req.body?.quoteId ?? null,
                    actor: 'gateway',
                    status: data.status,
                    reason: data.reason || null,
                    fill: data.status === 'filled' ? data : null,
                })
                await outbox.drainOnce()
            } catch (dbErr) {
                if (dbErr instanceof ConflictError) {
                    return res.status(409).json({ status: 'rejected', reason: dbErr.message })
                }
                storageFault = 'Storage write failed'
                console.error('[PG] order/fill persist failed:', dbErr?.message || dbErr)
                return res.status(503).json({ status: 'hold', reason: 'Event storage write failed', commandId: data.commandId })
            }
        } else if (data?.status === 'filled') {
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

app.get('/swap/:commandId', async (req, res) => {
    if (!/^[\w-]{1,80}$/.test(req.params.commandId)) return res.sendStatus(400)
    try {
        const { data } = await engine.get('/swap/' + req.params.commandId, { timeout: 1000 })
        res.json(data)
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data)
        }
        res.status(503).json({ error: 'AI engine offline' })
    }
})

app.get('/market-ledger', async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 50)
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 200 ? rawLimit : 50
    try {
        const { data } = await engine.get('/market-ledger', { params: { limit }, timeout: 1000 })
        res.json(data)
    } catch {
        res.status(503).json({ error: 'AI engine offline' })
    }
})

app.get('/policy-status', async (_req, res) => {
    try {
        const { data } = await engine.get('/policy-status', { timeout: 1000 })
        res.json(data)
    } catch {
        res.status(503).json({ error: 'Policy status unavailable' })
    }
})

app.get('/policy-comparison', async (_req, res) => {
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
    const { totalSolar, totalLoad } = req.body || {}
    if (!totalSolar || !totalLoad) {
        return res.status(400).json({ error: 'totalSolar and totalLoad required' })
    }
    const circuitsDir = path.join(__dirname, '..', 'blockchain', 'circuits')
    const wasmPath = path.join(circuitsDir, 'energy_proof_js', 'energy_proof.wasm')
    const zkeyPath = path.join(circuitsDir, 'energy_proof_0001.zkey')
    if (!fs.existsSync(wasmPath) || !fs.existsSync(zkeyPath)) {
        return res.status(503).json({
            error: 'Circuit artifacts not found. Run: cd blockchain/circuits && ./build.sh',
        })
    }
    try {
        const { groth16 } = await import('snarkjs')
        const input = {
            total_solar: String(totalSolar),
            total_load: String(totalLoad),
        }
        const { proof, publicSignals } = await groth16.fullProve(input, wasmPath, zkeyPath)
        res.json({ proof, publicSignals })
    } catch (e) {
        console.error('[ZK] Proof generation failed:', e)
        res.status(500).json({ error: e?.message || 'Proof generation failed' })
    }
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
            await outbox.drainOnce()
            console.log('  🗄️  PostgreSQL event store ready (001_core)')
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
