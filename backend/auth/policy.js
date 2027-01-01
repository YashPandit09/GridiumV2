// Pure NIST zero-trust RBAC authorization policy (Phase 7). Deny by default.
const ROLES = ['prosumer', 'operator', 'analyst', 'admin', 'auditor', 'lab_runner']

// Explicit allowlist per role. Client-supplied role or wallet labels are never trusted.
const ALLOW = {
    prosumer: new Set(['quote:create', 'order:read', 'node:read:own', 'trade:own', 'case:read:own']),
    operator: new Set(['market:read', 'market:pause', 'market:resume', 'case:approve_hold', 'case:approve_release']),
    analyst: new Set(['case:read:scoped', 'case:investigate', 'case:propose_hold']),
    admin: new Set(['identity:read_logs', 'device:enroll', 'device:revoke', 'session:revoke']),
    auditor: new Set(['history:read', 'history:export', 'case:read:only']),
    lab_runner: new Set(['lab:read', 'chaos:inject', 'chaos:reset']),
}

for (const role of ['operator', 'analyst', 'auditor']) ALLOW[role].add('case:list')

function authorize(subject, action, resource = {}) {
    if (!subject || typeof subject.role !== 'string' || !ROLES.includes(subject.role)) {
        return { allowed: false, reason: 'unauthenticated_or_unknown_role' }
    }
    const roleGrants = ALLOW[subject.role]
    if (!roleGrants) return { allowed: false, reason: 'unknown_role' }

    // Prosumer actions are strictly scoped to the subject's bound nodeId.
    if (action === 'node:read' || action === 'trade:execute' || action === 'case:read_status') {
        if (subject.role === 'prosumer') {
            if (!Number.isInteger(subject.nodeId) || resource.nodeId !== subject.nodeId) {
                return { allowed: false, reason: 'cross_node_denied' }
            }
            if (action === 'node:read' && roleGrants.has('node:read:own')) return { allowed: true }
            if (action === 'trade:execute' && roleGrants.has('trade:own')) return { allowed: true }
            if (action === 'case:read_status' && roleGrants.has('case:read:own')) return { allowed: true }
        }
        if (action === 'node:read' && (subject.role === 'lab_runner')) {
            return { allowed: true }
        }
        return { allowed: false, reason: 'role_denied' }
    }

    if (roleGrants.has(action)) return { allowed: true }
    return { allowed: false, reason: 'role_denied' }
}

module.exports = { ROLES, ALLOW, authorize }
