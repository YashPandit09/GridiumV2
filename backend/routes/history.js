// History, replay, storage status and redacted export routes (Phase 6).
const express = require('express')
const { eventView, tickView, orderView, replayView } = require('../auth/views')

function createHistoryRouter(getStore, { authorize = null } = {}) {
    const router = express.Router()

    function checkAccess(req, res, action) {
        if (!authorize) return true
        return authorize(req, res, action)
    }

    router.get('/storage-status', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) {
            return res.json({ configured: false, healthy: false, mode: 'unconfigured', counts: null })
        }
        try {
            await store.healthCheck()
            const counts = await store.reconcileCounts()
            return res.json({ configured: true, healthy: true, mode: 'postgresql', counts })
        } catch {
            return res.status(503).json({ configured: true, healthy: false, mode: 'postgresql', error: 'Storage unreachable' })
        }
    })

    router.get('/history/runs', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        try {
            res.json({ runs: await store.listRuns() })
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    router.get('/history/events', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        const runId = String(req.query.runId || '')
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return res.status(400).json({ error: 'Valid runId required' })
        try {
            const data = await store.listEvents({
                runId,
                cursor: Number(req.query.cursor || 0),
                limit: Number(req.query.limit || 100),
                source: req.query.source ? String(req.query.source) : null,
                type: req.query.type ? String(req.query.type) : null,
            })
            if (req.session) data.items = data.items.map(req.path.endsWith('/events') ? eventView : tickView)
            res.json(data)
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    router.get('/history/ticks', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        const runId = String(req.query.runId || '')
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return res.status(400).json({ error: 'Valid runId required' })
        try {
            const data = await store.listTicks({
                runId,
                cursor: Number(req.query.cursor || 0),
                limit: Number(req.query.limit || 200),
                source: req.query.source ? String(req.query.source) : null,
            })
            if (req.session) data.items = data.items.map(req.path.endsWith('/events') ? eventView : tickView)
            res.json(data)
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    router.get('/history/orders', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        const runId = String(req.query.runId || '')
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return res.status(400).json({ error: 'Valid runId required' })
        try {
            const orders = await store.listOrders({ runId, limit: Number(req.query.limit || 100) })
            res.json({ orders: req.session ? orders.map(orderView) : orders })
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    router.get('/history/replay/:runId', async (req, res) => {
        if (!await checkAccess(req, res, 'history:read')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(req.params.runId)) return res.status(400).json({ error: 'Invalid runId' })
        try {
            const replay = await store.replayRun(req.params.runId)
            if (!replay) return res.status(404).json({ error: 'Run not found' })
            res.json(req.session ? replayView(replay) : replay)
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    router.get('/history/export', async (req, res) => {
        if (!await checkAccess(req, res, 'history:export')) return
        const store = getStore()
        if (!store) return res.status(503).json({ error: 'Event storage unconfigured' })
        const runId = String(req.query.runId || '')
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) return res.status(400).json({ error: 'Valid runId required' })
        const format = req.query.format === 'csv' ? 'csv' : 'json'
        try {
            const exported = await store.exportRedacted({ runId, format, project: req.session ? eventView : undefined })
            if (!exported) return res.status(404).json({ error: 'Run not found' })
            res.setHeader('Content-Type', exported.contentType)
            res.setHeader('Content-Disposition', `attachment; filename="gridium-${runId}-redacted.${format}"`)
            res.send(exported.body)
        } catch {
            res.status(503).json({ error: 'Event storage unavailable' })
        }
    })

    return router
}

module.exports = { createHistoryRouter }
