const { ConflictError } = require('./store')
const { isDeepStrictEqual } = require('node:util')

function validTrade(b) {
    return b && Object.keys(b).length === 8 &&
        ['commandId', 'expectedRunId', 'quoteId'].every(k => typeof b[k] === 'string' && /^[\w-]{1,80}$/.test(b[k])) &&
        !b.commandId.startsWith('disp-') && ['stable_to_energy', 'energy_to_stable'].includes(b.side) &&
        [b.amountIn, b.minAmountOut, b.step, b.nodeId].every(n => Number.isSafeInteger(n) && n >= 0) &&
        b.amountIn > 0 && b.step <= 2147483647 && b.nodeId <= 15
}

async function intent(client, request, actor, receipt = null) {
    const keys = [request.expectedRunId, request.commandId]
    const inserted = await client.query(
        'INSERT INTO trade_intents(run_id,command_id,actor,request,receipt) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [...keys, actor, request, receipt])
    if (inserted.rowCount) return null
    const { rows: [prior] } = await client.query(
        'SELECT * FROM trade_intents WHERE run_id=$1 AND command_id=$2 FOR UPDATE', keys)
    if (actor !== prior.actor || !isDeepStrictEqual(request, prior.request)
        || (receipt && prior.receipt && !isDeepStrictEqual(receipt, prior.receipt))) {
        throw new ConflictError('Command ID conflict')
    }
    if (receipt && !prior.receipt) {
        await client.query('UPDATE trade_intents SET receipt=$3 WHERE run_id=$1 AND command_id=$2', [...keys, receipt])
    }
    return prior
}

async function applyReceipt(store, client, item, runId) {
    const { tick, orders, actor, command, request } = item
    if (item.runId !== runId || (tick && tick.runId !== runId) ||
        (request && (request.expectedRunId !== runId || orders.length !== 1 || request.commandId !== orders[0].commandId))) {
        throw new Error('Unrelated receipt')
    }
    for (const order of orders) {
        if (order.runId !== runId) throw new Error('Unrelated order')
        if (request) await intent(client, request, actor, order)
        await store.recordOrderAndFill({ ...order, actor, observedAt: item.observedAt,
            fill: order.status === 'filled' ? order : null }, client)
    }
    for (const posting of item.postings || []) {
        if (posting.runId !== runId) throw new Error('Unrelated posting')
        await store.recordEvent({
            eventId: runId + ':posting:' + posting.postingId, runId, step: posting.step,
            observedAt: item.observedAt, actor, source: 'market', correlationId: posting.postingId,
            type: 'POSTING', outcome: 'recorded', payload: posting,
        }, client)
    }
    if (tick) await store.recordTick(tick, {}, client)
    if (command) {
        await store.recordEvent({
            eventId: runId + ':command:' + command.commandId, runId, step: command.effectiveStep,
            observedAt: item.observedAt, actor: command.decision?.actor ?? actor,
            source: command.decision?.actor==='engine'?'engine':'operator', correlationId: command.commandId,
            type: command.event.startsWith('market_') ? 'MARKET_CONTROL' : 'CHAOS', outcome: command.status,
            payload: { command: command.event, effectiveStep: command.effectiveStep, decision: command.decision },
        }, client)
    }
}

function recovery(store, engine) {
    let tail = Promise.resolve()
    let migrated = false
    function serialize(fn) {
        const next = tail.then(fn)
        tail = next.catch(() => {})
        return next
    }
    async function consume(runId) {
        if (!migrated) {
            await store.migrate()
            migrated = true
        }
        const { rows: [head] } = await store.pool.query('SELECT * FROM engine_cursor')
        if (head && head.run_id !== runId) throw new Error('Engine run changed. Recovery required')
        let cursor = Number(head?.seq || 0)
        while (true) {
            const { data } = await engine.get('/internal/journal', { params: { after: cursor }, timeout: 3000 })
            if (data.runId !== runId || !Number.isSafeInteger(data.latest) || cursor > data.latest ||
                (!data.items.length && cursor !== data.latest)) throw new Error('Missing engine history')
            if (!data.items.length) return
            await store.withTx(async client => {
                await store.ensureRunTx(client, { runId, seed: data.seed })
                await client.query('INSERT INTO engine_cursor(run_id) VALUES ($1) ON CONFLICT DO NOTHING', [runId])
                const locked = await client.query(
                    'SELECT seq FROM engine_cursor WHERE run_id=$1 AND seq=$2 FOR UPDATE', [runId, cursor])
                if (!locked.rowCount) throw new Error('Conflicting checkpoint')
                for (const item of data.items) {
                    if (item.seq !== ++cursor || cursor > data.latest) throw new Error('Engine journal gap')
                    await applyReceipt(store, client, item, runId)
                }
                await client.query('UPDATE engine_cursor SET seq=$1', [cursor])
            })
            if (cursor === data.latest) return
        }
    }

    const options = actor => ({ timeout: 3000, headers: { 'X-Gridium-Actor': actor } })
    async function sync(runId) {
        await consume(runId)
        const unresolved = await store.pool.query(
            "SELECT 1 FROM orders WHERE status IN ('hold','unknown','accepted') LIMIT 1")
        if (unresolved.rowCount) throw new Error('Unresolved ledger entries')
        const pending = () => store.pool.query('SELECT * FROM trade_intents WHERE receipt IS NULL')
        const { rows } = await pending()
        for (const row of rows) {
            if (row.run_id !== runId) throw new Error('Unresolved prior run')
            await engine.post('/internal/reconcile', row.request, options(row.actor))
        }
        if (rows.length) {
            await consume(runId)
            if ((await pending()).rowCount) throw new Error('Unresolved settlements')
        }
    }

    async function trade(request, actor, canExecute = () => true) {
        return serialize(async () => {
            const runId = request.expectedRunId
            const { rows: [head] } = await store.pool.query('SELECT run_id FROM engine_cursor')
            if (head?.run_id !== runId) throw new ConflictError('Run changed')
            await sync(runId)
            if (!canExecute()) throw new ConflictError('Trading permission changed')
            const prior = await store.withTx(async client => {
                const holds = await client.query(
                    "SELECT id FROM incidents WHERE run_id=$1 AND node_id=$2 AND state='contained' ORDER BY id FOR SHARE",
                    [runId, request.nodeId])
                const existing = await intent(client, request, actor)
                if (existing || !holds.rowCount) return existing
                const receipt = { status: 'rejected', reason: 'Incident hold', commandId: request.commandId,
                    runId, nodeId: request.nodeId }
                await intent(client, request, actor, receipt)
                for (const hold of holds.rows) await require('../security/cases').blocked(client,hold.id,request.commandId)
                return { receipt }
            })
            if (prior?.receipt) return prior.receipt
            if (prior || !canExecute()) throw new Error('Pending reconciliation')
            try {
                const config = options(actor)
                config.headers['X-Gridium-Node'] = String(request.nodeId)
                await engine.post('/swap', request, config)
            } catch (error) {
                if (error.response?.status === 409) {
                    await sync(runId)
                    throw new ConflictError('Market or run changed')
                }
                if (error.response?.status !== 422) throw error
            }
            // Answer only from a committed database receipt. Never retry an economic operation here.
            await consume(runId)
            const { rows: [result] } = await store.pool.query(
                'SELECT receipt FROM trade_intents WHERE run_id=$1 AND command_id=$2', [runId, request.commandId])
            if (!result?.receipt) throw new Error('Missing receipt')
            return result.receipt
        })
    }
    return { sync: runId => serialize(() => sync(runId)), trade }
}

module.exports = { recovery, validTrade }
