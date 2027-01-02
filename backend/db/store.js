// PostgreSQL event store, idempotent order/fill ledger, transactional outbox writer, replay, and redacted exports.
const { applyLedger } = require('../market/portfolio')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const Ajv = require('ajv')
const addFormats = require('ajv-formats')
const { Pool } = require('pg')

const eventSchema = require('../../schemas/event.v1.json')
const validateEvent = addFormats(new Ajv()).compile(eventSchema)

const MIGRATION_FILE = path.join(__dirname, '001_core.sql')
const REDACTED_KEYS = /(secret|token|password|private|key|signature|authorization|cookie|pem)/i

class ConflictError extends Error {
    constructor(message) {
        super(message)
        this.name = 'ConflictError'
        this.statusCode = 409
    }
}

function csvSafeCell(value) {
    if (value === null || value === undefined) return ''
    let s = typeof value === 'object' ? JSON.stringify(value) : String(value)
    // Prevent CSV formula injection (OWASP CSV injection guidance).
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return `"${s.replaceAll('"', '""')}"`
}

function redactPayload(obj) {
    if (!obj || typeof obj !== 'object') return {}
    if (Array.isArray(obj)) return obj.map(item => (item && typeof item === 'object' ? redactPayload(item) : item))
    const out = {}
    for (const [k, v] of Object.entries(obj)) {
        if (REDACTED_KEYS.test(k)) {
            out[k] = '[REDACTED]'
        } else if (k === 'nodes' && Array.isArray(v)) {
            // Keep raw per-household readings out of operational event payloads.
            out.nodeCount = v.length
        } else if (v && typeof v === 'object') {
            out[k] = redactPayload(v)
        } else {
            out[k] = v
        }
    }
    return out
}

function computeTermsDigest({ runId, side, amountIn, minAmountOut, feeBps, step, nodeId = null }) {
    const canonical = JSON.stringify([runId, side, String(amountIn), String(minAmountOut), Number(feeBps), Number(step), nodeId ?? null])
    return crypto.createHash('sha256').update(canonical).digest('hex')
}

function findSequenceGaps(values) {
    const gaps = []
    for (let i = 1; i < values.length; i++) {
        if (values[i] > values[i - 1] + 1) {
            gaps.push({ from: values[i - 1] + 1, to: values[i] - 1 })
        }
    }
    return gaps
}

function createStore(connectionString, { revision = 'local', poolOptions = {} } = {}) {
    const pool = new Pool({
        connectionString,
        max: 10,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 2000,
        ...poolOptions,
    })

    // pg emits idle connection failures outside the query promise.
    pool.on('error', () => console.warn('[PG] Idle connection lost'))

    async function withTx(fn, existing = null) {
        if (existing) return fn(existing)
        const client = await pool.connect()
        try {
            await client.query('BEGIN')
            const result = await fn(client)
            await client.query('COMMIT')
            return result
        } catch (err) {
            try { await client.query('ROLLBACK') } catch { /* ignore */ }
            throw err
        } finally {
            client.release()
        }
    }

    async function migrate() {
        const sql = fs.readFileSync(MIGRATION_FILE, 'utf8')
        await withTx(async client => {
            await client.query('SELECT pg_advisory_xact_lock(64002)')
            await client.query(sql)
            await client.query(fs.readFileSync(path.join(__dirname, '002_recovery.sql'), 'utf8'))
            await client.query(fs.readFileSync(path.join(__dirname, '003_security.sql'), 'utf8'))
            await client.query("INSERT INTO schema_migrations(version) VALUES ('002_recovery') ON CONFLICT DO NOTHING")
            await client.query(
                'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
                ['001_core'],
            )
        })
    }

    async function ensureRunTx(client, { runId, seed = null, mode = 'simulated', runRevision = revision }) {
        await client.query(
            `INSERT INTO runs (run_id, seed, revision, mode)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (run_id) DO NOTHING`,
            [runId, seed, runRevision, mode],
        )
    }

    async function nextSeqTx(client, runId) {
        const { rows } = await client.query(
            'UPDATE runs SET next_seq = next_seq + 1 WHERE run_id = $1 RETURNING next_seq - 1 AS seq',
            [runId],
        )
        return Number(rows[0].seq)
    }

    async function insertEventAndOutboxTx(client, evt, topic = 'grid_event') {
        const safePayload = redactPayload(evt.payload || {})
        const record = {
            schemaVersion: 1,
            eventId: evt.eventId,
            runId: evt.runId,
            sequence: Number(evt.sequence),
            step: Number(evt.step),
            observedAt: evt.observedAt,
            receivedAt: evt.receivedAt,
            actor: evt.actor,
            source: evt.source,
            correlationId: evt.correlationId,
            type: evt.type,
            outcome: evt.outcome,
            reason: evt.reason ?? null,
            payload: safePayload,
        }
        if (!validateEvent(record)) {
            const err = new Error('Invalid event record: ' + JSON.stringify(validateEvent.errors))
            err.statusCode = 400
            throw err
        }
        const inserted = await client.query(
            `INSERT INTO events (
                event_id, run_id, sequence, step, observed_at, received_at,
                actor, source, correlation_id, type, outcome, reason, schema_version, payload
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,1,$13::jsonb)
            ON CONFLICT (event_id) DO NOTHING
            RETURNING event_id`,
            [
                record.eventId, record.runId, record.sequence, record.step,
                record.observedAt, record.receivedAt, record.actor, record.source,
                record.correlationId, record.type, record.outcome, record.reason,
                JSON.stringify(safePayload),
            ],
        )
        if (inserted.rowCount === 0) return { duplicate: true, event: record }

        const outboxPayload = {
            id: record.eventId,
            eventId: record.eventId,
            runId: record.runId,
            sequence: record.sequence,
            step: record.step,
            type: record.type,
            outcome: record.outcome,
            reason: record.reason,
            actor: record.actor,
            source: record.source,
            timestamp: Date.parse(record.observedAt),
            message: evt.message || `${record.type} · ${record.outcome}${record.reason ? ` (${record.reason})` : ''}`,
            ...safePayload,
        }
        await client.query(
            `INSERT INTO outbox (event_id, run_id, topic, payload)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (event_id) DO NOTHING`,
            [record.eventId, record.runId, topic, JSON.stringify(outboxPayload)],
        )
        return { duplicate: false, event: record, outboxPayload }
    }

    async function recordEvent({
        eventId, runId, step = 0, observedAt, receivedAt, actor = 'gateway',
        source = 'gateway', correlationId, type, outcome = 'recorded',
        reason = null, payload = {}, topic = 'grid_event', message = null,
    }, tx = null) {
        const nowIso = new Date().toISOString()
        const obs = observedAt || nowIso
        const rcv = receivedAt || nowIso
        return withTx(async client => {
            await ensureRunTx(client, { runId })
            await client.query('SELECT run_id FROM runs WHERE run_id=$1 FOR UPDATE', [runId])
            const existing = await client.query('SELECT sequence FROM events WHERE event_id = $1', [eventId])
            const sequence = existing.rowCount > 0 ? Number(existing.rows[0].sequence) : await nextSeqTx(client, runId)
            return insertEventAndOutboxTx(client, {
                eventId, runId, sequence, step, observedAt: obs, receivedAt: rcv,
                actor, source, correlationId: correlationId || eventId,
                type, outcome, reason, payload, message,
            }, topic)
        }, tx)
    }

    async function recordTick(tick, { actor = 'engine', correlationId = null } = {}, tx = null) {
        const receivedAt = tick.receivedAt || new Date().toISOString()
        const observedAt = tick.observedAt || new Date(tick.timestamp).toISOString()
        return withTx(async client => {
            await ensureRunTx(client, { runId: tick.runId, mode: tick.settlementMode || 'simulated' })
            const insTick = await client.query(
                `INSERT INTO ticks (
                    run_id, episode, episode_step, step, event_id, sim_time,
                    observed_at, received_at, source, energy_wh, stable_minor, fee_bps, payload
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
                ON CONFLICT (run_id, step) DO NOTHING
                RETURNING step`,
                [
                    tick.runId, tick.episode, tick.episodeStep, tick.step, tick.eventId,
                    tick.simTime, observedAt, receivedAt, tick.source,
                    Math.round(tick.energyWh), Math.round(tick.stableMinor), Math.round(tick.feeBps),
                    JSON.stringify(tick),
                ],
            )
            if (insTick.rowCount === 0) return { duplicate: true }
            const sequence = await nextSeqTx(client, tick.runId)
            await insertEventAndOutboxTx(client, {
                eventId: `${tick.runId}:tick:${tick.step}`,
                runId: tick.runId,
                sequence,
                step: tick.step,
                observedAt,
                receivedAt,
                actor,
                source: 'engine',
                correlationId: correlationId || tick.eventId,
                type: 'TICK',
                outcome: 'recorded',
                reason: null,
                payload: {
                    episode: tick.episode,
                    episodeStep: tick.episodeStep,
                    energyWh: Math.round(tick.energyWh),
                    stableMinor: Math.round(tick.stableMinor),
                    feeBps: Math.round(tick.feeBps),
                    policyMode: tick.policyMode,
                    settlementMode: tick.settlementMode,
                    nodeCount: tick.nodes.length,
                },
                message: `Tick ${tick.step} · fee ${Math.round(tick.feeBps)} bps`,
            }, 'simulation_event')
            return { duplicate: false, sequence }
        }, tx)
    }

    async function recordOrderAndFill({
        runId, commandId, side, amountIn, minAmountOut, feeBps, step, nodeId = null,
        quoteId = null, actor = 'gateway', correlationId = null, status, reason = null,
        termsDigest = null, fill = null, observedAt = null, topic = 'grid_event',
    }, tx = null) {
        const digest = termsDigest || computeTermsDigest({ runId, side, amountIn, minAmountOut, feeBps, step, nodeId })
        const nowIso = new Date().toISOString()
        const obs = observedAt || nowIso
        return withTx(async client => {
            await ensureRunTx(client, { runId })
            await client.query('SELECT run_id FROM runs WHERE run_id=$1 FOR UPDATE', [runId])
            const existing = await client.query(
                `SELECT o.*, f.delivery_id, f.amount_out AS fill_amount_out, f.fee_amount,
                        f.new_energy_wh, f.new_stable_minor, f.filled_at
                 FROM orders o
                 LEFT JOIN fills f ON f.run_id = o.run_id AND f.command_id = o.command_id
                 WHERE o.run_id = $1 AND o.command_id = $2`,
                [runId, commandId],
            )
            if (existing.rowCount > 0) {
                const row = existing.rows[0]
                if (row.terms_digest !== digest || row.actor !== actor || row.quote_id !== quoteId
                    || row.side !== side || Number(row.amount_in) !== amountIn || Number(row.min_amount_out) !== minAmountOut
                    || row.node_id !== nodeId || row.step !== step || row.fee_bps !== feeBps) {
                    throw new ConflictError('Command ID conflict: different order terms')
                }
                if (row.status === status) {
                    if (status === 'filled' && (row.delivery_id !== fill?.deliveryId
                        || Number(row.fill_amount_out) !== fill.amountOut || Number(row.fee_amount) !== (fill.feeAmount ?? 0)
                        || Number(row.new_energy_wh) !== fill.newEnergyReserveWh
                        || Number(row.new_stable_minor) !== fill.newStableReserveMinor || amountIn !== fill.amountIn)) {
                        throw new ConflictError('Conflicting settlement receipt')
                    }
                    return { duplicate: true, order: row }
                }
                if (!['unknown', 'hold', 'accepted'].includes(row.status)
                    || !['filled', 'rejected', 'expired'].includes(status)) throw new ConflictError('Invalid transition')
                await client.query('UPDATE orders SET status=$3, reason=$4 WHERE run_id=$1 AND command_id=$2',
                    [runId, commandId, status, reason])
            } else await client.query(
                `INSERT INTO orders (
                    run_id, command_id, terms_digest, side, amount_in, min_amount_out,
                    fee_bps, step, node_id, quote_id, actor, status, reason
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
                [runId, commandId, digest, side, String(amountIn), String(minAmountOut),
                 Number(feeBps), Number(step), nodeId, quoteId, actor, status, reason],
            )

            if (status === 'filled') {
                if (!fill || fill.amountIn !== amountIn) throw new ConflictError('Missing or inconsistent receipt')
                await client.query(
                    `INSERT INTO fills (
                        delivery_id, run_id, command_id, amount_in, amount_out,
                        fee_amount, new_energy_wh, new_stable_minor
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
                    [fill.deliveryId, runId, commandId, String(fill.amountIn), String(fill.amountOut),
                     String(fill.feeAmount ?? 0), String(fill.newEnergyReserveWh), String(fill.newStableReserveMinor)],
                )
            }

            const sequence = await nextSeqTx(client, runId)
            const outcome = ['filled', 'rejected', 'expired', 'unknown', 'hold', 'accepted'].includes(status) ? status : 'recorded'
            const eventId = `${runId}:swap:${commandId}${existing.rowCount ? ':final' : ''}`
            const msg = status === 'filled' && fill
                ? `Simulated swap · ${side === 'stable_to_energy'
                    ? `${(Number(fill.amountIn) / 1e6).toFixed(2)} USDC → ${(Number(fill.amountOut) / 1000).toFixed(3)} kWh`
                    : `${(Number(fill.amountIn) / 1000).toFixed(3)} kWh → ${(Number(fill.amountOut) / 1e6).toFixed(4)} USDC`} (fee ${feeBps} bps)`
                : `Swap ${commandId} · ${status}${reason ? ` (${reason})` : ''}`

            const evRes = await insertEventAndOutboxTx(client, {
                eventId,
                runId,
                sequence,
                step,
                observedAt: obs,
                receivedAt: nowIso,
                actor,
                source: 'market',
                correlationId: correlationId || commandId,
                type: 'SWAP',
                outcome,
                reason,
                payload: {
                    commandId,
                    nodeId,
                    side,
                    amountIn: Number(amountIn),
                    feeBps: Number(feeBps),
                    status,
                    deliveryId: fill?.deliveryId ?? null,
                    amountOut: fill ? Number(fill.amountOut) : null,
                },
                message: msg,
            }, topic)
            if (status === 'filled') await require('../security/cases').fill(client,
                { runId, nodeId, commandId, side, fill, eventId, obs })
            return { duplicate: false, sequence, event: evRes.event, outboxPayload: evRes.outboxPayload }
        }, tx)
    }

    async function listRuns() {
        const { rows } = await pool.query(
            `SELECT r.run_id AS "runId", r.seed, r.revision, r.mode, r.started_at AS "startedAt",
                    (SELECT COUNT(*)::int FROM ticks t WHERE t.run_id = r.run_id) AS "tickCount",
                    (SELECT COUNT(*)::int FROM events e WHERE e.run_id = r.run_id) AS "eventCount",
                    (SELECT COUNT(*)::int FROM fills f WHERE f.run_id = r.run_id) AS "fillCount"
             FROM runs r
             ORDER BY r.started_at DESC
             LIMIT 100`,
        )
        return rows
    }

    async function listEvents({ runId, cursor = 0, limit = 100, source = null, type = null }, snapshot = null) {
        const safeLimit = snapshot ? null : Math.max(1, Math.min(500, Number(limit) || 100))
        const params = [runId, Number(cursor) || 0]
        const where = ['run_id = $1', 'sequence > $2']
        if (source && source !== 'all') {
            params.push(source)
            where.push(`source = $${params.length}`)
        }
        if (type && type !== 'all') {
            params.push(type)
            where.push(`type = $${params.length}`)
        }
        params.push(safeLimit)
        const { rows } = await (snapshot || pool).query(
            `SELECT event_id AS "eventId", run_id AS "runId", sequence, step,
                    observed_at AS "observedAt", received_at AS "receivedAt",
                    actor, source, correlation_id AS "correlationId",
                    type, outcome, reason, schema_version AS "schemaVersion", payload
             FROM events
             WHERE ${where.join(' AND ')}
             ORDER BY sequence ASC
             LIMIT $${params.length}`,
            params,
        )
        const items = rows.map(r => ({ ...r, sequence: Number(r.sequence) }))
        const nextCursor = items.length === safeLimit ? items[items.length - 1].sequence : null
        // Check gaps on unfiltered sequence stream for the requested window.
        const gaps = (!source || source === 'all') && (!type || type === 'all')
            ? findSequenceGaps([Number(cursor), ...items.map(r => r.sequence)])
            : []
        return { items, nextCursor, gaps }
    }

    async function listTicks({ runId, cursor = 0, limit = 200, source = null }, snapshot = null) {
        const safeLimit = snapshot ? null : Math.max(1, Math.min(500, Number(limit) || 200))
        const params = [runId, Number(cursor) || 0]
        const where = ['run_id = $1', 'step > $2']
        if (source && source !== 'all') {
            params.push(source)
            where.push(`source = $${params.length}`)
        }
        params.push(safeLimit)
        const { rows } = await (snapshot || pool).query(
            `SELECT step, episode, episode_step AS "episodeStep", event_id AS "eventId",
                    sim_time AS "simTime", observed_at AS "observedAt", received_at AS "receivedAt",
                    source, energy_wh AS "energyWh", stable_minor AS "stableMinor",
                    fee_bps AS "feeBps", payload
             FROM ticks
             WHERE ${where.join(' AND ')}
             ORDER BY step ASC
             LIMIT $${params.length}`,
            params,
        )
        const items = rows.map(r => ({
            ...r,
            energyWh: Number(r.energyWh),
            stableMinor: Number(r.stableMinor),
        }))
        const nextCursor = items.length === safeLimit ? items[items.length - 1].step : null
        const gaps = findSequenceGaps([Number(cursor), ...items.map(r => r.step)])
        return { items, nextCursor, gaps }
    }

    async function listOrders({ runId, limit = 100 }, snapshot = null) {
        const safeLimit = snapshot ? null : Math.max(1, Math.min(500, Number(limit) || 100))
        const { rows } = await (snapshot || pool).query(
            `SELECT o.command_id AS "commandId", o.terms_digest AS "termsDigest", o.side,
                    o.amount_in AS "amountIn", o.min_amount_out AS "minAmountOut",
                    o.fee_bps AS "feeBps", o.step, o.node_id AS "nodeId", o.actor,
                    o.status, o.reason, o.created_at AS "createdAt",
                    f.delivery_id AS "deliveryId", f.amount_out AS "amountOut",
                    f.fee_amount AS "feeAmount", f.new_energy_wh AS "newEnergyWh",
                    f.new_stable_minor AS "newStableMinor"
             FROM orders o
             LEFT JOIN fills f ON f.run_id = o.run_id AND f.command_id = o.command_id
             WHERE o.run_id = $1
             ORDER BY o.created_at DESC, o.command_id ASC
             LIMIT $2`,
            [runId, safeLimit],
        )
        return rows.map(r => ({
            ...r,
            amountIn: Number(r.amountIn),
            minAmountOut: Number(r.minAmountOut),
            amountOut: r.amountOut !== null ? Number(r.amountOut) : null,
            feeAmount: r.feeAmount !== null ? Number(r.feeAmount) : null,
            newEnergyWh: r.newEnergyWh !== null ? Number(r.newEnergyWh) : null,
            newStableMinor: r.newStableMinor !== null ? Number(r.newStableMinor) : null,
        }))
    }

    async function replayRun(runId) {
        return withTx(async client => {
            await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            return readSnapshot(client, runId)
        })
    }

    async function readSnapshot(client, runId) {
        const runRes = await client.query('SELECT run_id AS "runId", seed, revision, mode, started_at AS "startedAt" FROM runs WHERE run_id = $1', [runId])
        if (runRes.rowCount === 0) return null
        // LIMIT NULL within the same snapshot only. Public cursor pages remain capped.
        const ticks = await listTicks({ runId }, client)
        const events = await listEvents({ runId }, client)
        const orders = await listOrders({ runId }, client)
        const ledgers = Array.from({ length: 16 }, () => [])
        const deliveries = new Map(orders.filter(o => o.deliveryId).map(o => [o.deliveryId, o]))
        let energy = null, stable = null
        for (const e of events.items) {
            if (e.type === 'TICK') {
                energy = e.payload.energyWh
                stable = e.payload.stableMinor
            }
            if (e.type === 'POSTING' && e.outcome === 'recorded') {
                const { nodeId, kind, amount, costMinor } = e.payload
                if (!Number.isInteger(nodeId) || !ledgers[nodeId]) throw new Error('Invalid posting account')
                ledgers[nodeId].push({ kind, amount, costMinor })
            }
            if (e.type !== 'SWAP' || e.outcome !== 'filled') continue
            const order = deliveries.get(e.payload.deliveryId)
            if (!order) throw new Error('Missing settlement receipt')
            energy = order.newEnergyWh
            stable = order.newStableMinor
            const buy = order.side === 'stable_to_energy'
            ledgers[order.nodeId]?.push({
                side: order.side, feeAmount: order.feeAmount,
                energyWh: buy ? order.amountOut : order.amountIn,
                stableMinor: buy ? order.amountIn : order.amountOut,
            })
        }
        const wallets = ledgers.map(rows => {
            const { energyWh, stableMinor, collateralMinor, shares } =
                applyLedger({ energyWh: 100000, stableMinor: 100000000 }, rows)
            return { energyWh, stableMinor, ...(collateralMinor && { collateralMinor }), ...(shares && { shares }) }
        })
        const lastTick = ticks.items.at(-1) || null
        const filledOrders = orders.filter(o => o.status === 'filled')
        return {
            run: runRes.rows[0],
            ticks: ticks.items,
            events: events.items,
            orders,
            stepGaps: ticks.gaps,
            sequenceGaps: events.gaps,
            reconstructed: {
                tickCount: ticks.items.length,
                eventCount: events.items.length,
                lastSequence: events.items.at(-1)?.sequence ?? 0,
                fillCount: filledOrders.length,
                wallets,
                finalEnergyWh: energy,
                finalStableMinor: stable,
                finalFeeBps: lastTick?.feeBps ?? null,
                orderedEventIds: events.items.map(e => e.eventId),
            },
        }
    }

    async function exportRedacted({ runId, format = 'json', project = e => e }) {
        const replay = await replayRun(runId)
        if (!replay) return null
        const safeEvents = replay.events.map(project).map(e => ({
            schemaVersion: e.schemaVersion,
            eventId: e.eventId,
            runId: e.runId,
            sequence: e.sequence,
            step: e.step,
            observedAt: e.observedAt instanceof Date ? e.observedAt.toISOString() : e.observedAt,
            receivedAt: e.receivedAt instanceof Date ? e.receivedAt.toISOString() : e.receivedAt,
            actor: e.actor,
            source: e.source,
            correlationId: e.correlationId,
            type: e.type,
            outcome: e.outcome,
            reason: e.reason,
            payload: redactPayload(e.payload),
        }))
        const meta = {
            schemaVersion: 1,
            revision: replay.run.revision,
            runId,
            exportedAt: new Date().toISOString(),
            redacted: true,
        }
        if (format === 'csv') {
            const headers = [
                'schemaVersion', 'revision', 'eventId', 'runId', 'sequence', 'step',
                'observedAt', 'receivedAt', 'actor', 'source', 'correlationId',
                'type', 'outcome', 'reason', 'payload',
            ]
            const lines = [headers.join(',')]
            for (const e of safeEvents) {
                lines.push([
                    e.schemaVersion, meta.revision, e.eventId, e.runId, e.sequence, e.step,
                    e.observedAt, e.receivedAt, e.actor, e.source, e.correlationId,
                    e.type, e.outcome, e.reason, e.payload,
                ].map(csvSafeCell).join(','))
            }
            return { contentType: 'text/csv; charset=utf-8', body: lines.join('\n') + '\n' }
        }
        return {
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify({ ...meta, sequenceGaps: replay.sequenceGaps, stepGaps: replay.stepGaps, events: safeEvents }, null, 2) + '\n',
        }
    }

    async function reconcileCounts(runId = null) {
        const params = runId ? [runId] : []
        const filter = runId ? 'WHERE run_id = $1' : ''
        const { rows } = await pool.query(
            `SELECT
                (SELECT COUNT(*)::int FROM runs ${filter}) AS runs,
                (SELECT COUNT(*)::int FROM ticks ${filter}) AS ticks,
                (SELECT COUNT(*)::int FROM events ${filter}) AS events,
                (SELECT COUNT(*)::int FROM orders ${filter}) AS orders,
                (SELECT COUNT(*)::int FROM fills ${filter}) AS fills,
                (SELECT COUNT(*)::int FROM outbox ${filter}) AS outbox_total,
                (SELECT COUNT(*)::int FROM outbox ${filter ? `${filter} AND sent_at IS NULL` : 'WHERE sent_at IS NULL'}) AS outbox_pending,
                (SELECT COALESCE(MAX(sequence), 0)::bigint FROM events ${filter}) AS last_sequence`,
            params,
        )
        const r = rows[0]
        return { ...r, last_sequence: Number(r.last_sequence) }
    }

    async function pruneOlderThan(cutoffIso) {
        return withTx(async client => {
            const delEvents = await client.query(
                `DELETE FROM events e WHERE received_at < $1 AND type = 'TICK'
                 AND outcome = 'recorded'
                 AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.event_id=e.event_id AND sent_at IS NULL)
                 AND NOT EXISTS (SELECT 1 FROM orders a WHERE a.run_id=e.run_id AND a.status IN ('hold','unknown','accepted'))`,
                [cutoffIso],
            )
            const delTicks = await client.query(`DELETE FROM ticks t WHERE received_at < $1 AND NOT EXISTS
                (SELECT 1 FROM events e WHERE e.run_id=t.run_id AND e.step=t.step AND e.type='TICK')`, [cutoffIso])
            return { eventsDeleted: delEvents.rowCount, ticksDeleted: delTicks.rowCount }
        })
    }

    async function healthCheck() {
        await pool.query('SELECT 1')
        return true
    }

    async function close() {
        await pool.end()
    }

    return {
        pool,
        withTx,
        migrate,
        ensureRunTx,
        nextSeqTx,
        insertEventAndOutboxTx,
        recordEvent,
        recordTick,
        recordOrderAndFill,
        listRuns,
        listEvents,
        listTicks,
        listOrders,
        replayRun,
        exportRedacted,
        reconcileCounts,
        pruneOlderThan,
        healthCheck,
        close,
    }
}

module.exports = {
    ConflictError,
    computeTermsDigest,
    createStore,
    csvSafeCell,
    findSequenceGaps,
    redactPayload,
}
