// Gridium HTTP and Socket.IO gateway. Settlement remains unavailable.
const express = require('express')
const http = require('http')
const path = require('path')
const fs = require('fs')
const { Server } = require('socket.io')
const cors = require('cors')
const axios = require('axios')

// ── Config ──────────────────────────────────────────────────────────
const PORT = process.env.PORT || 8000
const HOST = process.env.GATEWAY_HOST || (process.env.RENDER ? '0.0.0.0' : '127.0.0.1')
const AI_ENGINE_URL = process.env.AI_ENGINE_URL || 'http://127.0.0.1:8001'
// Limit direct access to local engines. Remote configurations retain Axios proxy policy.
const engineHost = new URL(AI_ENGINE_URL).hostname
const loopback = ['localhost', 'localhost.', '[::1]'].includes(engineHost)
    || (require('node:net').isIPv4(engineHost) && engineHost.startsWith('127.'))
const engine = axios.create({
    baseURL: AI_ENGINE_URL,
    ...(loopback ? { proxy: false, maxRedirects: 0 } : {}),
})
// Poll twice per 500 ms simulation step to tolerate clock drift.
const POLL_INTERVAL_MS = 250


// ── Express + Socket.io Setup ───────────────────────────────────────
const app = express()
app.use(cors())
app.use(express.json())

// ── Static frontend (production) ────────────────────────────────────
const IS_PROD = process.env.NODE_ENV === 'production' || process.env.SERVE_STATIC === 'true'
const DIST_DIR = path.join(__dirname, '..', 'frontend', 'dist')

if (IS_PROD && fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR))
    console.log(`  📦  Serving static frontend from ${DIST_DIR}`)
}

const server = http.createServer(app)
const io = new Server(server, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    transports: ['websocket', 'polling'],
})


const feed = require('./stream').stream(io, engine)
const commands = ['cloud_cover', 'peak_demand', 'malicious_actor', 'delivery_fail', 'reset']
io.on('connection', socket => {
    for (const type of commands) {
        socket.on('chaos:' + type, async (payload, acknowledge) => {
            if (typeof acknowledge !== 'function') return
            acknowledge(await feed.command(type, payload))
        })
    }
})

// ── REST Endpoints (optional direct access) ─────────────────────────
app.get('/health', (_req, res) => res.json({ status: 'ok', gateway: 'AegisGrid v1' }))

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

app.post('/execute-trade', async (req, res) => {
    const reason = feed.stale()
    if (reason) {
        return res.status(503).json({ status: 'rejected', reason })
    }
    try {
        const { data } = await engine.post('/swap', req.body, { timeout: 1500 })
        if (data?.status === 'filled') feed.recordSwapEvent(data)
        res.json(data)
    } catch (error) {
        if (error.response) {
            return res.status(error.response.status).json(error.response.data)
        }
        res.status(503).json({ status: 'unavailable', error: 'AI engine offline' })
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

app.get('/node/:id', async (req, res) => {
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
server.listen(PORT, HOST, () => {
    console.log(`Gridium gateway listening on ${HOST}:${server.address().port}`)
    feed.poll()
    setInterval(feed.poll, POLL_INTERVAL_MS)
})
