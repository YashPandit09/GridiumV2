// Transactional outbox dispatcher guaranteeing at-least-once notification delivery after commits.
function createOutboxDispatcher(store, emit, { batchSize = 50 } = {}) {
    let draining = false

    async function drainOnce() {
        if (draining) return 0
        draining = true
        try {
            const rows = await store.withTx(async client => {
                const { rows: pending } = await client.query(
                    `SELECT outbox_id, event_id, topic, payload
                     FROM outbox
                     WHERE sent_at IS NULL
                     ORDER BY outbox_id ASC
                     LIMIT $1
                     FOR UPDATE SKIP LOCKED`,
                    [batchSize],
                )
                for (const row of pending) {
                    emit(row.topic, row.payload)
                    await client.query(
                        'UPDATE outbox SET sent_at = NOW(), attempts = attempts + 1 WHERE outbox_id = $1',
                        [row.outbox_id],
                    )
                }
                return pending
            })
            return rows.length
        } finally {
            draining = false
        }
    }

    return { drainOnce }
}

module.exports = { createOutboxDispatcher }
