// Fixture-level admission for the paired security replay (Phase 14).
// Reads cases on stdin, writes one {observation, enforcement} decision pair per case.
// Both modes share the signature check, duplicate suppression and evidence digest.
// Policy comes from backend/security/response.js. Labels never reach this process.
// This is not a run through the live gateway or PostgreSQL.
const crypto = require('node:crypto')
const { disposition, recoveryDecision } = require('../backend/security/response')

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')

function admit(log, entry) {
    const bytes = Buffer.from(JSON.stringify(entry.evidence))
    if (!crypto.verify(null, bytes, publicKey, entry.signature)) return false
    if (!log.has(entry.evidence.id)) log.set(entry.evidence.id, crypto.createHash('sha256').update(bytes).digest('hex'))
    return true
}

function decide(item, enforced) {
    const evidence = { id: item.event.id, reasons: item.event.reasons, observed: item.observed }
    const entry = { evidence, signature: crypto.sign(null, Buffer.from(JSON.stringify(evidence)), privateKey) }
    const log = new Map()
    const authenticated = admit(log, entry) && admit(log, entry)
    if (log.size !== 1) throw new Error('Duplicate evidence was recorded twice')
    const state = disposition(evidence.reasons, enforced)
    const next = item.following
    const release = state === 'held'
        ? recoveryDecision(true, next.length === 0,
            !next.includes('consistent') && !next.includes('delivered'), 'operator')
        : null
    return { id: evidence.id, authenticated, state, release, evidenceSha256: log.get(evidence.id) }
}

const cases = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(cases.map(item => ({
    observation: decide(item, false),
    enforcement: decide(item, true),
}))))
