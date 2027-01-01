// Short-lived server-side sessions, scrypt credential hashing, revocation, Origin/CSRF checks, and rate limiting (Phase 7).
const crypto = require('node:crypto')
const { sealData, unsealData } = require('iron-session')
const { ROLES } = require('./policy')

const DEFAULT_SESSION_TTL_MS = 15 * 60 * 1000
const DEFAULT_ALLOWED_ORIGINS = [
    'http://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1:8000',
    'http://localhost:8000',
    'http://127.0.0.1:18000',
    'http://127.0.0.1:18100',
]

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const derived = crypto.scryptSync(String(password), salt, 32).toString('hex')
    return `${salt}:${derived}`
}

function verifyPassword(password, storedHash) {
    if (typeof storedHash !== 'string' || !storedHash.includes(':')) return false
    const [salt, expectedHex] = storedHash.split(':')
    const derived = crypto.scryptSync(String(password), salt, 32)
    const expected = Buffer.from(expectedHex, 'hex')
    if (derived.length !== expected.length) return false
    return crypto.timingSafeEqual(derived, expected)
}

function hashToken(rawToken) {
    return crypto.createHash('sha256').update(String(rawToken)).digest('hex')
}

function createRateLimiter({ windowMs = 60_000, maxRequests = 60 } = {}) {
    const buckets = new Map()
    return key => {
        const now = Date.now()
        const entry = buckets.get(key)
        if (!entry || now - entry.start >= windowMs) {
            buckets.set(key, { start: now, count: 1 })
            return true
        }
        if (entry.count >= maxRequests) return false
        entry.count++
        return true
    }
}

function createSessionManager({
    ttlMs = DEFAULT_SESSION_TTL_MS,
    allowedOrigins = DEFAULT_ALLOWED_ORIGINS,
    now = Date.now,
    onRevoke = null,
} = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 100 || ttlMs > DEFAULT_SESSION_TTL_MS) throw new Error('Invalid session lifetime')
    const seal = { password: crypto.randomBytes(32).toString('hex'), ttl: Math.ceil(ttlMs / 1000) }
    const users = new Map()
    // Keyed by SHA-256 hash of raw bearer token so raw session secrets are never stored in memory maps.
    const sessions = new Map()
    const socketsBySession = new Map()
    const allowedSet = new Set(allowedOrigins)

    function registerUser({ userId, username, password, role, nodeId = null }) {
        if (![username, userId].every(x => typeof x === 'string' && /^[a-zA-Z0-9_.@-]{1,64}$/.test(x))
            || users.has(username) || [...users.values()].some(u => u.userId === userId)
            || !ROLES.includes(role) || typeof password !== 'string' || password.length < 8
            || (role === 'prosumer' && (!Number.isInteger(nodeId) || nodeId < 0 || nodeId > 14))) {
            throw new Error('Invalid lab identity')
        }
        users.set(username, {
            userId,
            username,
            passwordHash: hashPassword(password),
            role,
            nodeId,
        })
    }

    async function authenticate(username, password) {
        const user = users.get(username)
        if (!user || !verifyPassword(password, user.passwordHash)) return null
        const sessionId = crypto.randomUUID()
        const token = await sealData({ sessionId }, seal)
        const csrfToken = crypto.randomBytes(16).toString('base64url')
        const tokenHash = hashToken(token)
        const issuedAt = now()
        const record = {
            sessionId,
            tokenHash,
            csrfToken,
            userId: user.userId,
            username: user.username,
            role: user.role,
            nodeId: user.nodeId,
            issuedAt,
            expiresAt: issuedAt + ttlMs,
            revoked: false,
        }
        sessions.set(tokenHash, record)
        record.timer = setTimeout(() => revokeBySessionId(sessionId), ttlMs)
        record.timer.unref()
        return {
            token,
            csrfToken,
            sessionId,
            userId: user.userId,
            role: user.role,
            nodeId: user.nodeId,
            expiresAt: new Date(record.expiresAt).toISOString(),
        }
    }

    function active(record) {
        return Boolean(record && !record.revoked && now() < record.expiresAt)
    }

    async function verifyToken(rawToken) {
        if (typeof rawToken !== 'string' || !rawToken) return null
        const record = sessions.get(hashToken(rawToken))
        if (!active(record)) return null
        const { sessionId } = await unsealData(rawToken, seal)
        return sessionId === record.sessionId && active(record) ? record : null
    }

    function extractToken(req) {
        const header = req.headers?.authorization || ''
        if (typeof header === 'string' && header.startsWith('Bearer ')) {
            return header.slice(7).trim()
        }
        return ''
    }

    function checkOrigin(originHeader, { requirePresent = false } = {}) {
        if (!originHeader) return !requirePresent
        return allowedSet.has(originHeader)
    }

    function checkCsrf(req, session) {
        // Non-browser API calls using Authorization header without Origin are safe from classic cookie CSRF.
        if (!req.headers?.origin) return true
        if (!checkOrigin(req.headers.origin, { requirePresent: true })) return false
        const provided = req.headers['x-csrf-token']
        return typeof provided === 'string' && provided === session.csrfToken
    }

    function attachSocket(sessionId, socket) {
        let set = socketsBySession.get(sessionId)
        if (!set) {
            set = new Set()
            socketsBySession.set(sessionId, set)
        }
        set.add(socket)
        socket.once('disconnect', () => {
            const current = socketsBySession.get(sessionId)
            if (current) {
                current.delete(socket)
                if (current.size === 0) socketsBySession.delete(sessionId)
            }
        })
    }

    function revokeBySessionId(sessionId) {
        let found = false
        for (const rec of sessions.values()) {
            if (rec.sessionId === sessionId) {
                rec.revoked = true
                clearTimeout(rec.timer)
                sessions.delete(rec.tokenHash)
                found = true
            }
        }
        const attached = socketsBySession.get(sessionId)
        if (attached) {
            for (const sock of attached) {
                sock.emit('auth_revoked', { reason: 'session_revoked' })
                sock.disconnect(true)
            }
            socketsBySession.delete(sessionId)
        }
        if (found && onRevoke) onRevoke(sessionId)
        return found
    }

    function revokeToken(rawToken) {
        const rec = sessions.get(hashToken(rawToken))
        if (!rec) return false
        return revokeBySessionId(rec.sessionId)
    }

    return {
        active,
        list: () => [...sessions.values()].filter(active).map(({ userId, role, sessionId }) => ({ userId, role, sessionId })),
        registerUser,
        authenticate,
        verifyToken,
        extractToken,
        checkOrigin,
        checkCsrf,
        attachSocket,
        revokeBySessionId,
        revokeToken,
        hashToken,
    }
}

module.exports = {
    DEFAULT_ALLOWED_ORIGINS,
    DEFAULT_SESSION_TTL_MS,
    createRateLimiter,
    createSessionManager,
    hashPassword,
    hashToken,
    verifyPassword,
}
