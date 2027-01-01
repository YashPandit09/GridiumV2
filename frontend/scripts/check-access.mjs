// Run from the repository root with a built frontend and the lab Python environment active.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import postgres from '../../backend/db/pg_local.js'

async function port() {
    const server = createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const value = server.address().port
    server.close()
    await once(server, 'close')
    return String(value)
}

const executablePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => p && existsSync(p))
assert.ok(executablePath, 'Set CHROME_PATH to a Chromium browser')
const pg = await postgres.startTempPostgres()
const children = []
let browser
try {
    const roles = ['prosumer', 'operator', 'admin', 'auditor', 'lab_runner', 'analyst']
    const users = roles.map(role => ({ userId: role, username: role, role, nodeId: role === 'prosumer' ? 0 : null,
        password: randomBytes(16).toString('hex') }))
    const ai = await port(), gateway = await port()
    const url = 'http://127.0.0.1:' + gateway
    const common = { ...process.env, AUTH_REQUIRED: '1', ENGINE_SHARED_SECRET: randomBytes(32).toString('hex'),
        GRIDIUM_JOURNAL: path.join(pg.tmpRoot, 'engine.sqlite'), AI_PORT: ai }
    children.push(spawn(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
        ['ai-engine/main.py'], { env: common, stdio: 'ignore' }))
    children.push(spawn(process.execPath, ['backend/index.js'], { env: { ...common,
        DATABASE_URL: pg.connectionString, PORT: gateway, GATEWAY_HOST: '127.0.0.1',
        AI_ENGINE_URL: 'http://127.0.0.1:' + ai, ALLOWED_ORIGINS: url, SERVE_STATIC: 'true',
        LAB_USERS_JSON: JSON.stringify(users), SESSION_TTL_MS: '6500',
    }, stdio: 'ignore' }))
    for (let attempt = 0; ; attempt++) {
        if (attempt > 200) throw new Error('Protected service did not become ready')
        const status = await fetch(url + '/health').then(r => r.json()).catch(() => null)
        if (status?.storage === 'postgresql') break
        await delay(200)
    }
    browser = await chromium.launch({ executablePath, headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }))
    await page.goto(url + '/replay')
    const button = name => page.getByRole('button', { name, exact: true })
    async function login(username, password) {
        await page.getByLabel('Username').fill(username)
        await page.getByLabel('Password').fill(password)
        await button('Sign in').click()
    }
    await login('unknown', randomBytes(16).toString('hex'))
    await page.getByRole('alert').waitFor()
    await page.getByText('Read-only sample').waitFor()
    assert.equal(await button('Sign out').count(), 0)
    for (const { role, password } of users) {
        await login(role, password)
        await button('Sign out').waitFor()
        if (role === 'prosumer') {
            await page.getByText('Household 0').waitFor()
            await button('Simulate sale of 100 Wh').click()
            await page.getByText(/Filled ·/).waitFor()
        } else if (role === 'auditor') {
            await page.getByTestId('storage-badge').filter({ hasText: 'PostgreSQL Connected' }).waitFor()
            const download = page.waitForEvent('download')
            await button('Export JSON (redacted)').click()
            assert.equal(await (await download).failure(), null)
        } else if (role === 'operator') {
            for (const action of ['pause', 'resume']) {
                await button(action + ' market').click()
                await page.getByText('Market ' + action + 'd', { exact: true }).waitFor()
            }
        } else if (role === 'admin') {
            await button('Refresh sessions and identity log').click()
            await button('Revoke session').first().waitFor()
        } else if (role === 'lab_runner') {
            await button('reset').click()
            await page.getByText('reset · cleared').waitFor()
        } else {
            await page.getByText(/No assigned cases/).waitFor()
        }
        if (role !== 'analyst') await button('Sign out').click()
        await button('Sign in').waitFor({ timeout: 10000 })
        console.log('PASS protected browser', role)
    }
    assert.deepEqual(errors, [])
} finally {
    await browser?.close()
    for (const child of children.reverse()) {
        if (child.exitCode !== null || child.signalCode) continue
        const ended = once(child, 'exit')
        child.kill()
        await ended
    }
    pg.stop()
}
