// Ed25519 simulated meter enrollment, rotation, revocation, freshness, and unique sequence verification (Phase 7).
const crypto = require('node:crypto')
const Ajv = require('ajv')
const addFormats = require('ajv-formats')
const readingSchema = require('../../schemas/reading.v1.json')

const validateReading = addFormats(new Ajv()).compile(readingSchema)

function canonicalReadingBytes(reading) {
    // Byte-for-byte identical canonical JSON ordering shared with ai-engine/device_client.py.
    const obj = {
        deviceId: reading.deviceId,
        generationKW: Number(reading.generationKW),
        loadKW: Number(reading.loadKW),
        nodeId: Number(reading.nodeId),
        observedAt: reading.observedAt,
        registrationVersion: Number(reading.registrationVersion),
        runId: reading.runId,
        schemaVersion: 1,
        sequence: Number(reading.sequence),
        socPct: Number(reading.socPct),
        units: { charge: '%', power: 'kW' },
    }
    return Buffer.from(JSON.stringify(obj), 'utf8')
}

function createDeviceRegistry({ store = null, maxAgeMs = 30_000, now = Date.now } = {}) {
    // In-memory map backs non-DB unit tests; PostgreSQL `devices` & `readings` tables persist when store is provided.
    const memoryDevices = new Map()
    const memorySeqs = new Set()

    const keyFor = (deviceId, version) => `${deviceId}#v${version}`

    async function enroll({ deviceId, registrationVersion = 1, nodeId, publicKeyPem }) {
        if (!/^[A-Za-z0-9_:-]{1,80}$/.test(deviceId)) throw new Error('Invalid deviceId')
        if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 14) throw new Error('Invalid nodeId')
        if (!Number.isInteger(registrationVersion) || registrationVersion < 1) throw new Error('Invalid registrationVersion')
        // Verify public key parses as Ed25519 (reject private keys!).
        if (typeof publicKeyPem !== 'string' || /PRIVATE KEY/i.test(publicKeyPem)) {
            throw new Error('Only public keys may be registered')
        }
        const keyObj = crypto.createPublicKey(publicKeyPem)
        if (keyObj.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')

        if (store) {
            await store.withTx(async client => {
                // Revoke prior active version only during explicit rotation; keep old rows for historical integrity.
                await client.query(
                    `INSERT INTO devices (device_id, registration_version, node_id, public_key_pem, status)
                     VALUES ($1, $2, $3, $4, 'active')
                     ON CONFLICT (device_id, registration_version) DO NOTHING`,
                    [deviceId, registrationVersion, nodeId, publicKeyPem],
                )
            })
        }
        memoryDevices.set(keyFor(deviceId, registrationVersion), {
            deviceId, registrationVersion, nodeId, publicKeyPem, status: 'active',
        })
        return { deviceId, registrationVersion, nodeId, status: 'active' }
    }

    async function revoke(deviceId, registrationVersion = null) {
        if (store) {
            if (registrationVersion === null) {
                await store.pool.query(
                    "UPDATE devices SET status = 'revoked', revoked_at = NOW() WHERE device_id = $1 AND status = 'active'",
                    [deviceId],
                )
            } else {
                await store.pool.query(
                    "UPDATE devices SET status = 'revoked', revoked_at = NOW() WHERE device_id = $1 AND registration_version = $2",
                    [deviceId, registrationVersion],
                )
            }
        }
        for (const rec of memoryDevices.values()) {
            if (rec.deviceId === deviceId && (registrationVersion === null || rec.registrationVersion === registrationVersion)) {
                rec.status = 'revoked'
            }
        }
    }

    async function lookup(deviceId, registrationVersion) {
        if (store) {
            const { rows } = await store.pool.query(
                `SELECT device_id AS "deviceId", registration_version AS "registrationVersion",
                        node_id AS "nodeId", public_key_pem AS "publicKeyPem", status
                 FROM devices
                 WHERE device_id = $1 AND registration_version = $2`,
                [deviceId, registrationVersion],
            )
            return rows[0] || null
        }
        return memoryDevices.get(keyFor(deviceId, registrationVersion)) || null
    }

    async function ingestReading(reading) {
        if (!validateReading(reading)) {
            return { accepted: false, status: 400, reason: 'invalid_reading_schema' }
        }
        const observedMs = Date.parse(reading.observedAt)
        const currentMs = now()
        if (!Number.isFinite(observedMs) || observedMs > currentMs + 5000 || currentMs - observedMs > maxAgeMs) {
            return { accepted: false, status: 422, reason: 'stale_or_future_reading' }
        }
        const dev = await lookup(reading.deviceId, reading.registrationVersion)
        if (!dev) return { accepted: false, status: 403, reason: 'unknown_device' }
        if (dev.status !== 'active') return { accepted: false, status: 403, reason: 'revoked_device' }
        if (dev.nodeId !== reading.nodeId) return { accepted: false, status: 403, reason: 'node_binding_mismatch' }

        const payloadBuf = canonicalReadingBytes(reading)
        const sigBuf = Buffer.from(reading.signatureB64, 'base64')
        let validSig = false
        try {
            validSig = crypto.verify(null, payloadBuf, dev.publicKeyPem, sigBuf)
        } catch {
            validSig = false
        }
        if (!validSig) return { accepted: false, status: 401, reason: 'invalid_signature' }

        const payloadHash = crypto.createHash('sha256').update(payloadBuf).digest('hex')
        if (store) {
            try {
                await store.withTx(async client => {
                    await store.ensureRunTx(client, { runId: reading.runId })
                    const ins = await client.query(
                        `INSERT INTO readings (
                            run_id, device_id, registration_version, node_id, sequence,
                            observed_at, received_at, generation_kw, load_kw, soc_pct,
                            payload_sha256, signature_b64, status, reason
                        ) VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8,$9,$10,$11,'accepted',NULL)
                        ON CONFLICT (run_id, device_id, sequence) DO NOTHING
                        RETURNING id`,
                        [
                            reading.runId, reading.deviceId, reading.registrationVersion,
                            reading.nodeId, reading.sequence, reading.observedAt,
                            reading.generationKW, reading.loadKW, reading.socPct,
                            payloadHash, reading.signatureB64,
                        ],
                    )
                    if (ins.rowCount === 0) {
                        const err = new Error('duplicate_reading_sequence')
                        err.code = 'DUP_SEQ'
                        throw err
                    }
                    const seq = await store.nextSeqTx(client, reading.runId)
                    await store.insertEventAndOutboxTx(client, {
                        eventId: `${reading.runId}:reading:${reading.deviceId}:${reading.sequence}`,
                        runId: reading.runId,
                        sequence: seq,
                        step: 0,
                        observedAt: reading.observedAt,
                        receivedAt: new Date(currentMs).toISOString(),
                        actor: `device:${reading.deviceId}@v${reading.registrationVersion}`,
                        source: 'device',
                        correlationId: `${reading.deviceId}:${reading.sequence}`,
                        type: 'READING',
                        outcome: 'accepted',
                        reason: null,
                        // Omit raw private load/generation numbers from operational logs.
                        payload: {
                            deviceId: reading.deviceId,
                            registrationVersion: reading.registrationVersion,
                            nodeId: reading.nodeId,
                            deviceSequence: reading.sequence,
                            payloadSha256: payloadHash,
                        },
                    })
                })
                return { accepted: true, status: 201, payloadSha256: payloadHash }
            } catch (err) {
                if (err.code === 'DUP_SEQ') {
                    return { accepted: false, status: 409, reason: 'duplicate_reading_sequence' }
                }
                throw err
            }
        }

        const seqKey = `${reading.runId}:${reading.deviceId}:${reading.sequence}`
        if (memorySeqs.has(seqKey)) {
            return { accepted: false, status: 409, reason: 'duplicate_reading_sequence' }
        }
        memorySeqs.add(seqKey)
        return { accepted: true, status: 201, payloadSha256: payloadHash }
    }

    return { enroll, revoke, lookup, ingestReading }
}

module.exports = { canonicalReadingBytes, createDeviceRegistry }
