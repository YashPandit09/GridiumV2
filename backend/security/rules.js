const limits = { capacity: 6, delay: 20, volume: 20000 }
function meter(reading, now) {
    const alerts = []
    const delay = (now - Date.parse(reading.observedAt)) / 1000
    if (reading.generationKW > limits.capacity)
        alerts.push({ rule: 'capacity', severity: 'high', expected: '0–6 kW', observed: reading.generationKW })
    if (delay > limits.delay)
        alerts.push({ rule: 'stale', severity: 'medium', expected: '≤20 s', observed: delay })
    return alerts
}

// Use the previous committed pool snapshot in journal sequence, including same-step fills.
async function market(db, { runId, nodeId, side, fill, commandId, eventId }) {
    const { rows: [volume] } = await db.query(`
        SELECT sum(CASE WHEN side='energy_to_stable' THEN f.amount_in ELSE f.amount_out END) AS wh,
               array_agg(command_id ORDER BY command_id) AS orders
        FROM orders o JOIN fills f USING(run_id,command_id)
        WHERE run_id=$1 AND node_id=$2 AND o.created_at >= now()-interval '60 seconds'`, [runId,nodeId])
    const alerts = []
    if (volume.wh > limits.volume) alerts.push({ rule: 'volume', severity: 'medium',
        expected: '≤20000 Wh/min', observed: Number(volume.wh), orders: volume.orders })
    const { rows: [prev] } = await db.query(`
        SELECT e.event_id, coalesce(f.new_energy_wh,t.energy_wh) AS wh,
               coalesce(f.new_stable_minor,t.stable_minor) AS stable
        FROM events e LEFT JOIN ticks t ON e.type='TICK' AND t.run_id=e.run_id AND t.step=e.step
        LEFT JOIN fills f ON e.type='SWAP' AND f.run_id=e.run_id AND f.command_id=e.payload->>'commandId'
        WHERE e.run_id=$1 AND e.event_id<>$2 AND (t.step IS NOT NULL OR f.command_id IS NOT NULL)
        ORDER BY e.sequence DESC LIMIT 1`, [runId,eventId])
    if (prev) {
        const sale = side === 'energy_to_stable'
        const expected = [Number(prev.wh)+(sale ? fill.amountIn : -fill.amountOut),
            Number(prev.stable)+(sale ? -fill.amountOut : fill.amountIn)]
        const observed = [fill.newEnergyReserveWh,fill.newStableReserveMinor]
        if (expected.some((v,i) => v !== observed[i])) alerts.push({ rule: 'reserves', severity: 'high',
            expected, observed, prior: prev.event_id, orders: [commandId] })
    }
    return alerts
}
module.exports = { meter, market }
