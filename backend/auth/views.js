// Explicit allowlists keep new engine fields private until reviewed.
function marketView({ runId, step, timestamp, feeBps, energyWh, stableMinor, price, paused }) {
    return { runId, step, timestamp, feeBps, energyWh, stableMinor, price, paused }
}

function socketView(session, topic, data) {
    if (topic === 'feed_status' || topic === 'stream_gap') return data
    if (topic === 'grid_event') {
        const { eventId, type, outcome, step, runId, commandId, deliveryId } = data
        if (session.role === 'prosumer' && type === 'SWAP' && data.actor === 'prosumer:' + session.userId
            && data.nodeId === session.nodeId) return { eventId, runId, type, step, outcome, commandId, deliveryId }
        if (session.role === 'operator' && type === 'MARKET_CONTROL') return { eventId, type, runId, step, outcome }
        if (session.role === 'lab_runner' && type === 'CHAOS') return { eventId, type, runId, step, outcome }
    }
    if (topic !== 'simulation_tick') return null
    if (session.role === 'lab_runner') return data
    if (session.role === 'operator') return marketView(data)
    if (session.role !== 'prosumer') return null
    const own = data.nodes.find(node => node.nodeId === session.nodeId)
    return own && { runId: data.runId, step: data.step, timestamp: data.timestamp, nodes: [own] }
}

function eventView(e) {
    const id = e.runId + ':event:' + e.sequence
    return { ...e, actor: 'redacted', eventId: id, correlationId: id, payload: {},
        reason: e.type === 'ACCESS_DENIED' ? e.reason : null }
}

function tickView({ payload: _private, ...tick }) {
    return tick
}

function orderView({ side, step, status, feeBps }) {
    return { side, step, status, feeBps }
}

function replayView(replay) {
    const state = { ...replay.reconstructed }
    delete state.wallets
    const events = replay.events.map(eventView)
    return { ...replay, ticks: replay.ticks.map(tickView), events, orders: replay.orders.map(orderView),
        reconstructed: { ...state, orderedEventIds: events.map(e => e.eventId) } }
}

module.exports = { marketView, socketView, eventView, tickView, orderView, replayView }
