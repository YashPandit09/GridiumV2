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

    function checkVersion(last, version, node) {
        if (version !== (last?.registrationVersion || 0) + 1 || (last && last.nodeId !== node)) {
            throw Object.assign(new Error('Device version or binding conflict'), { statusCode: 409 })
        }
    }

    async function audit(client, actor, action, deviceId, registrationVersion) {
        await store.recordEvent({
            eventId: 'device:' + crypto.randomUUID(), runId: 'security-audit', actor, type: action,
            payload: { deviceId, registrationVersion },
        }, client)
    }

    async function enroll({ deviceId, registrationVersion = 1, nodeId, publicKeyPem }, actor = 'local') {
        if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_:-]{1,80}$/.test(deviceId)) throw new Error('Invalid deviceId')
        if (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 14) throw new Error('Invalid nodeId')
        if (!Number.isInteger(registrationVersion) || registrationVersion < 1 || registrationVersion > 2147483647) throw new Error('Invalid registrationVersion')
        // Verify public key parses as Ed25519 (reject private keys!).
        if (typeof publicKeyPem !== 'string' || /PRIVATE KEY/i.test(publicKeyPem)) {
            throw new Error('Only public keys may be registered')
        }
        const keyObj = crypto.createPublicKey(publicKeyPem)
        if (keyObj.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 public key')

        publicKeyPem = keyObj.export({ type: 'spki', format: 'pem' })
        if (store) {
            await store.withTx(async client => {
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [deviceId])
                const { rows } = await client.query(
                    `SELECT registration_version AS "registrationVersion", node_id AS "nodeId"
                     FROM devices WHERE device_id=$1 ORDER BY registration_version DESC LIMIT 1 FOR UPDATE`, [deviceId])
                checkVersion(rows[0], registrationVersion, nodeId)
                await client.query("UPDATE devices SET status='revoked', revoked_at=NOW() WHERE device_id=$1 AND status='active'", [deviceId])
                await client.query(
                    `INSERT INTO devices (device_id, registration_version, node_id, public_key_pem, status)
                     VALUES ($1, $2, $3, $4, 'active')
                     `,
                    [deviceId, registrationVersion, nodeId, publicKeyPem],
                )
                await audit(client, actor, 'DEVICE_ENROLLED', deviceId, registrationVersion)
            })
            return { deviceId, registrationVersion, nodeId, status: 'active' }
        }
        const last = [...memoryDevices.values()].filter(d => d.deviceId === deviceId).at(-1)
        checkVersion(last, registrationVersion, nodeId)
        if (last) last.status = 'revoked'
        memoryDevices.set(keyFor(deviceId, registrationVersion), {
            deviceId, registrationVersion, nodeId, publicKeyPem, status: 'active',
        })
        return { deviceId, registrationVersion, nodeId, status: 'active' }
    }

    async function revoke(deviceId, registrationVersion = null, actor = 'local') {
        if (store) {
            return store.withTx(async client => {
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [deviceId])
                const result = await client.query(
                    `UPDATE devices SET status='revoked', revoked_at=NOW()
                     WHERE device_id=$1 AND ($2::integer IS NULL OR registration_version=$2)
                       AND status='active' RETURNING registration_version`, [deviceId, registrationVersion])
                if (!result.rowCount) return false
                await audit(client, actor, 'DEVICE_REVOKED', deviceId, result.rows[0].registration_version)
                return true
            })
        }
        let revoked = false
        for (const rec of memoryDevices.values()) {
            if (rec.deviceId === deviceId && (registrationVersion === null || rec.registrationVersion === registrationVersion)) {
                rec.status = 'revoked'
                revoked = true
            }
        }
        return revoked
    }

    async function lookup(deviceId, registrationVersion, tx) {
        if (store) {
            const { rows } = await (tx || store.pool).query(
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

    async function ingestReading(reading, tx = null) {
        if (store && !tx) return store.withTx(client => ingestReading(reading, client))
        if (!validateReading(reading)) {
            return { accepted: false, status: 400, reason: 'invalid_reading_schema' }
        }
        if (tx) {
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reading.deviceId])
            await tx.query('SELECT 1 FROM devices WHERE device_id=$1 AND registration_version=$2 FOR UPDATE',
                [reading.deviceId, reading.registrationVersion])
        }
        const observedMs = Date.parse(reading.observedAt)
        const currentMs = now()
        if (!Number.isFinite(observedMs) || observedMs > currentMs + 5000 || currentMs - observedMs > maxAgeMs) {
            return { accepted: false, status: 422, reason: 'stale_or_future_reading' }
        }
        const dev = await lookup(reading.deviceId, reading.registrationVersion, tx)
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
            const client = tx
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
                return { accepted: false, status: 409, reason: 'duplicate_reading_sequence' }
            }
            const seq = await store.nextSeqTx(client, reading.runId)
            await store.insertEventAndOutboxTx(client, {
                eventId: 'reading:' + payloadHash,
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
            await require('../security/cases').reading(client, reading, payloadHash, currentMs)
            return { accepted: true, status: 201, payloadSha256: payloadHash }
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
