// Phase 7 exhaustive RBAC role matrix tests (default deny, cross-node isolation, no spoofed roles).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ROLES, authorize } = require('../auth/policy')

test('every declared role allows only its assigned scope and denies forbidden actions', () => {
    const matrix = [
        // prosumer (bound to node 0)
        [{ role: 'prosumer', nodeId: 0 }, 'node:read', { nodeId: 0 }, true],
        [{ role: 'prosumer', nodeId: 0 }, 'node:read', { nodeId: 1 }, false],
        [{ role: 'prosumer', nodeId: 0 }, 'trade:execute', { nodeId: 0 }, true],
        [{ role: 'prosumer', nodeId: 0 }, 'trade:execute', { nodeId: 1 }, false],
        [{ role: 'prosumer', nodeId: 0 }, 'case:read_status', { nodeId: 0 }, true],
        [{ role: 'prosumer', nodeId: 0 }, 'case:approve_hold', {}, false],
        [{ role: 'prosumer', nodeId: 0 }, 'device:enroll', {}, false],
        [{ role: 'prosumer', nodeId: 0 }, 'chaos:inject', {}, false],
        [{ role: 'prosumer', nodeId: 0 }, 'history:export', {}, false],

        // operator
        [{ role: 'operator' }, 'market:read', {}, true],
        [{ role: 'operator' }, 'market:pause', {}, true],
        [{ role: 'operator' }, 'case:approve_hold', {}, true],
        [{ role: 'operator' }, 'device:enroll', {}, false],
        [{ role: 'operator' }, 'history:export', {}, false],

        // analyst
        [{ role: 'analyst' }, 'case:read:scoped', {}, true],
        [{ role: 'analyst' }, 'case:investigate', {}, true],
        [{ role: 'analyst' }, 'case:propose_hold', {}, true],
        [{ role: 'analyst' }, 'case:approve_hold', {}, false],
        [{ role: 'analyst' }, 'trade:execute', { nodeId: 0 }, false],
        [{ role: 'analyst' }, 'device:revoke', {}, false],

        // admin
        [{ role: 'admin' }, 'identity:read_logs', {}, true],
        [{ role: 'admin' }, 'device:enroll', {}, true],
        [{ role: 'admin' }, 'device:revoke', {}, true],
        [{ role: 'admin' }, 'session:revoke', {}, true],
        [{ role: 'admin' }, 'trade:execute', { nodeId: 0 }, false],
        [{ role: 'admin' }, 'case:approve_hold', {}, false],

        // auditor
        [{ role: 'auditor' }, 'history:read', {}, true],
        [{ role: 'auditor' }, 'history:export', {}, true],
        [{ role: 'auditor' }, 'case:read:only', {}, true],
        [{ role: 'auditor' }, 'device:enroll', {}, false],
        [{ role: 'auditor' }, 'chaos:reset', {}, false],
        [{ role: 'auditor' }, 'trade:execute', { nodeId: 0 }, false],

        // lab_runner
        [{ role: 'lab_runner' }, 'lab:read', {}, true],
        [{ role: 'lab_runner' }, 'chaos:inject', {}, true],
        [{ role: 'lab_runner' }, 'chaos:reset', {}, true],
        [{ role: 'lab_runner' }, 'device:enroll', {}, false],
        [{ role: 'lab_runner' }, 'case:approve_hold', {}, false],
    ]

    for (const role of ROLES) {
        assert.ok(matrix.some(([subj]) => subj.role === role), `Role ${role} must have matrix coverage`)
    }
    for (const [subject, action, resource, expected] of matrix) {
        const decision = authorize(subject, action, resource)
        assert.equal(decision.allowed, expected, `${subject.role} -> ${action} (${JSON.stringify(resource)}) expected ${expected}`)
    }
})

test('unknown roles, null subjects, and spoofed fields are denied by default', () => {
    assert.equal(authorize(null, 'node:read', { nodeId: 0 }).allowed, false)
    assert.equal(authorize({ role: 'superadmin' }, 'device:enroll').allowed, false)
    assert.equal(authorize({ role: 'prosumer', nodeId: 0 }, 'unknown:action').allowed, false)
    assert.equal(authorize({ role: 'prosumer' }, 'node:read', { nodeId: 0 }).allowed, false)
})
