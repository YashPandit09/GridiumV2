// Run from the repository root with a built frontend and the lab Python environment active.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { randomBytes, generateKeyPairSync, sign } from 'node:crypto'
import database from '../../backend/db/store.js'
import meters from '../../backend/auth/devices.js'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { port } from './browser-port.mjs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import postgres from '../../backend/db/pg_local.js'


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
    const ai = await port(), gateway = await port(ai)
    const url = 'http://127.0.0.1:' + gateway
    const common = { ...process.env, AUTH_REQUIRED: '1', ENGINE_SHARED_SECRET: randomBytes(32).toString('hex'),
        GRIDIUM_JOURNAL: path.join(pg.tmpRoot, 'engine.sqlite'), AI_PORT: ai }
    children.push(spawn(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
        ['ai-engine/main.py'], { env: common, stdio: 'ignore' }))
    children.push(spawn(process.execPath, ['backend/index.js'], { env: { ...common,
        DATABASE_URL: pg.connectionString, PORT: gateway, GATEWAY_HOST: '127.0.0.1',
        AI_ENGINE_URL: 'http://127.0.0.1:' + ai, ALLOWED_ORIGINS: url, SERVE_STATIC: 'true',
        LAB_USERS_JSON: JSON.stringify(users), SESSION_TTL_MS: '15000',
        GRIDIUM_PUBLIC_DEMO: '1', REQUIRE_STORAGE: '1',
    }, stdio: 'ignore' }))
    for (let attempt = 0; ; attempt++) {
        if (attempt > 200) throw new Error('Protected service did not become ready')
        const status = await fetch(url + '/health').then(r => r.json()).catch(() => null)
        if (status?.storage === 'postgresql' && (await fetch(url + '/ready')).ok) break
        await delay(200)
    }
    browser = await chromium.launch({ executablePath, headless: true })
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1440, height: 920 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('response', r=>{
        if (r.status()>=400) console.log('HTTP', r.status(), new URL(r.url()).pathname)
    })
    page.on('pageerror', err => errors.push(err.message))
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }))
    await page.goto(url + '/replay')
    async function capture(name) {
        if (!process.env.DEMO_FRAMES) return
        await page.screenshot({ path: path.join(process.env.DEMO_FRAMES, name+'.png') })
    }
    const button = name => page.getByRole('button', { name, exact: true })
    async function login(username, password) {
        await page.getByLabel('Username').fill(username)
        await page.getByLabel('Password').fill(password)
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/auth/login')
        await button('Sign in').click()
        assert.equal((await response).status(), username==='unknown'?401:200, 'Login '+username)
    }
    await login('unknown', randomBytes(16).toString('hex'))
    await page.getByRole('alert').waitFor()
    async function sell() {
        // Only a definitive quote rejection permits another sale attempt.
        for (let attempt=0; attempt<4; attempt++) {
            const response = page.waitForResponse(r=>new URL(r.url()).pathname==='/execute-trade')
            await button('Simulate sale of 100 Wh').click()
            const trade = await response
            if (trade.ok()) break
            const reason = (await trade.json()).detail?.reason
            assert.ok(attempt<3 && trade.status()===422 && /^Quote (expired|terms changed)/.test(reason),
                'Sale failed with HTTP '+trade.status()+' '+reason)
            await page.getByText(/Rejected · Quote/).waitFor()
        }
        await page.getByText(/Filled ·/).waitFor()
    }
    assert.equal((await fetch(url + '/auth/demo', {method:'POST'})).status, 403)
    await page.goto(url+'/')
    await page.getByRole('heading',{name:'Neighborhood grid'}).waitFor()
    const joining = page.waitForResponse(r => new URL(r.url()).pathname === '/auth/demo')
    await button('Try the live demo').click()
    const visitor = await (await joining).json()
    assert.equal(visitor.role, 'prosumer')
    assert.equal(visitor.nodeId, 14)
    await page.getByText('Household 14', {exact:true}).waitFor()
    await sell()
    const headers = { Origin:url, Authorization:'Bearer ' + visitor.token,
        'X-CSRF-Token': visitor.csrfToken, 'Content-Type':'application/json' }
    assert.equal((await fetch(url + '/node/0', {headers})).status, 403)
    assert.equal((await fetch(url + '/execute-trade', {method:'POST',headers,
        body:JSON.stringify({nodeId:14,side:'energy_to_stable',amountIn:200})})).status, 403)
    await button('Sign out').click()
    await button('Try the live demo').waitFor()
    console.log('PASS interactive visitor, confirmed sale and account limits')
    assert.equal(await button('Sign out').count(), 0)
    await button('Sign in').click()
    await page.waitForURL(url+'/replay')
    const selectMeterCase = () => page.getByRole('navigation',{name:'Incidents'})
        .getByRole('button').filter({hasText:'Node 0 ·'}).filter({hasText:/capacity/i}).click()
    let followUp
    for (const { role, password } of users) {
        const initialCases = role === 'analyst'
            ? page.waitForResponse(r => new URL(r.url()).pathname === '/security') : null
        await login(role, password)
        await button('Sign out').waitFor()
        if (role === 'prosumer') {
            await page.getByText('Household 0').waitFor()
            await page.getByText(/Node 0 · weighted average/).waitFor()
            await capture('household')
            await sell()
        } else if (role === 'auditor') {
            if (process.env.CHAIN_SWAP_HASH) {
                await button('Read confirmed receipts').click()
                await page.getByText('4885510 Wh · 431000000 micro-USDC').waitFor()
                const swap = page.locator('li').filter({hasText:process.env.CHAIN_SWAP_HASH}).first()
                await swap.getByText('Open confirmed receipt').click()
                const receipt = JSON.parse(await swap.locator('pre:visible').innerText())
                assert.equal(receipt.transactionHash,process.env.CHAIN_SWAP_HASH)
                assert.equal(receipt.status,'0x1')
                await page.getByText(/Contract tests ·/).click()
                await page.getByText(/after penalty 431000050/).waitFor()
            }
            await page.getByTestId('storage-badge').filter({ hasText: 'PostgreSQL Connected' }).waitFor()
            const download = page.waitForEvent('download')
            await button('Export JSON (redacted)').click()
            assert.equal(await (await download).failure(), null)
        } else if (role === 'operator') {
            await page.getByText('Realized volatility').waitFor()
            for (const action of ['restrict','pause','recover','resume']) {
                await page.getByLabel('Decision reason').fill('Continuity drill '+action)
                await button(action + ' market').click()
                await page.getByText('Decision recorded · '+action,{exact:true}).waitFor()
                if(action==='pause'){
                    await page.route('**/market/risk',route=>route.abort())
                    await page.getByText(/Stale · retain hold/).waitFor()
                    assert.equal(await button('recover market').isDisabled(),true)
                    await page.unroute('**/market/risk')
                    await page.getByText(/Stale · retain hold/).waitFor({state:'hidden'})
                }
            }
        } else if (role === 'admin') {
            await button('Refresh sessions and identity log').click()
            await button('Revoke session').first().waitFor()
        } else if (role === 'lab_runner') {
            await page.getByText('Recorded resilience study').waitFor()
            await page.getByLabel('Scenario').selectOption('cloud')
            await button('Reveal fixture label').click()
            await page.getByText('Control',{exact:true}).waitFor()
            await button('reset').click()
            await page.getByText('reset · cleared').waitFor()
        } else {
            // Market volume or price alerts may already exist before the meter drill.
            const overview = await initialCases
            assert.equal(overview.status(), 200)
            const { cases } = await overview.json()
            assert.ok(Array.isArray(cases))
            const incidents = page.getByRole('navigation', { name:'Incidents' }).getByRole('button')
            if (cases.length === 0) {
                await page.getByText(/No assigned cases/).waitFor()
            } else {
                await incidents.first().waitFor()
                assert.equal(await incidents.count(), cases.length)
                assert.equal(await incidents.filter({hasText:/capacity/i}).count(), 0)
            }
            const store = database.createStore(pg.connectionString)
            try {
                const { publicKey, privateKey } = generateKeyPairSync('ed25519')
                const deviceId = 'roof-01', nodeId = 0
                await meters.createDeviceRegistry({ store }).enroll({ deviceId, nodeId,
                    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }) })
                const { rows: [head] } = await store.pool.query('SELECT run_id FROM engine_cursor')
                const r = { runId: head.run_id, nodeId, deviceId, sequence: 1, registrationVersion: 1,
                    schemaVersion: 1, observedAt: new Date().toISOString(), generationKW: 28,
                    loadKW: 1.5, socPct: 72, units: { power: 'kW', charge: '%' } }
                r.signatureB64 = sign(null, meters.canonicalReadingBytes(r), privateKey).toString('base64')
                assert.equal((await fetch(url+'/readings', { method: 'POST',
                    headers: { 'Content-Type':'application/json' }, body: JSON.stringify(r) })).status, 201)
                followUp = async () => {
                    Object.assign(r,{sequence:2,generationKW:4,observedAt:new Date().toISOString()})
                    r.signatureB64 = sign(null,meters.canonicalReadingBytes(r),privateKey).toString('base64')
                    assert.equal((await fetch(url+'/readings',{method:'POST',
                        headers:{'Content-Type':'application/json'},body:JSON.stringify(r)})).status,201)
                }
            } finally { await store.close() }
            await button('Refresh cases').click()
            await selectMeterCase()
            assert.equal(await incidents.filter({hasText:/capacity/i}).count(), 1)
            await page.getByText(/28 kW solar/).waitFor()
            await page.getByLabel('Private note').fill('Compare adjacent meters and inspect calibration history.')
            await button('Record investigate').click()
            await page.getByText(/Private note ·/).waitFor()
            await capture('investigate')
            if (process.env.SOC_SCREENSHOT) await page.screenshot({ path: process.env.SOC_SCREENSHOT })
        }
        if (role !== 'analyst') await button('Sign out').click()
        await button('Sign in').waitFor({ timeout: 20000 })
        console.log('PASS protected browser', role)
    }
    console.log('Checking hold and recovery')
    await page.goto(url+'/soc')
    await login('operator',users.find(u=>u.role==='operator').password)
    await page.getByRole('heading',{name:'Security operations'}).waitFor()
    await page.getByRole('navigation',{name:'Incidents'}).waitFor()
    await selectMeterCase()
    await page.getByLabel('Private note').fill('Check the disputed household sale.')
    await button('Record hold').click()
    await button('Record release').waitFor()
    await capture('hold')
    await button('Sign out').click()
    await login('prosumer', users.find(u=>u.role==='prosumer').password)
    await button('Simulate sale of 100 Wh').click()
    const rejection = page.getByText(/^Rejected · Incident hold · /)
    await rejection.waitFor()
    const blockedId = (await rejection.innerText()).split(' · ').at(-1)
    assert.ok(blockedId)
    await capture('rejected')
    await button('Sign out').click()
    await login('operator', users.find(u=>u.role==='operator').password)
    await selectMeterCase()
    await page.getByText('Rejected during hold · '+blockedId).waitFor()
    await page.getByLabel('Private note').fill('Check whether recovery is permitted without a new reading.')
    // A release has two independent gates. Exercise the evidence check only
    // when the feed is ready. Retry only a recorded, definitive feed denial.
    async function releaseWithReadyFeed(expectedStatus) {
        for(let attempt=0;attempt<3;attempt++){
            const deadline=Date.now()+3500
            while(!(await fetch(url+'/ready')).ok){
                assert.ok(Date.now()<deadline,'Recovery feed did not become ready')
                await delay(100)
            }
            const decision=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/release') &&
                r.request().method()==='POST')
            await button('Record release').click()
            const response=await decision
            if(response.ok()){
                assert.equal(response.status(),expectedStatus)
                return
            }
            assert.equal(response.status(),409)
            await page.getByText(/Unconfirmed. Refresh/).waitFor()
            const snapshot=page.waitForResponse(r=>r.url()===url+'/security' && r.request().method()==='GET')
            await button('Refresh cases').click()
            const id=new URL(response.url()).pathname.split('/')[2]
            const item=(await (await snapshot).json()).cases.find(c=>c.id===id)
            assert.equal(item.state,'contained')
            const denial=item.timeline.filter(e=>e.action==='denied').at(-1)
            assert.ok(denial,'Missing denial in case timeline')
            if(denial.reason==='Recovery feed unavailable' && !process.env.CAPTURE_TOUR){
                await page.getByText(/denied Recovery feed unavailable/).last().waitFor()
                continue
            }
            assert.equal(denial.reason,'release denied')
            assert.equal(expectedStatus,409)
            await page.getByText(/denied release denied/).waitFor()
            return
        }
        assert.fail('Recovery feed unavailable for three release checks')
    }
    await releaseWithReadyFeed(409)
    await followUp()
    await button('Refresh cases').click()
    await page.getByText(/4 kW solar/).waitFor()
    await capture('reading')
    await page.getByLabel('Private note').fill('Meter recalibrated and ledger reviewed.')
    await releaseWithReadyFeed(200)
    await page.getByText(/release Calibration verified/).waitFor()
    await capture('release')
    await button('Sign out').click()
    await login('analyst',users.find(u=>u.role==='analyst').password)
    await selectMeterCase()
    await page.getByLabel('Private note').fill('Confirmed sensor fault. Review calibration schedule.')
    await button('Record close').click()
    await page.getByText(/close Sensor fault/).waitFor()
    await button('Sign out').click()
    await login('auditor',users.find(u=>u.role==='auditor').password)
    await selectMeterCase()
    await page.getByText(/close Sensor fault/).waitFor()
    await page.getByText(/investigate Check calibration/).waitFor()
    assert.equal(await page.getByText(/28 kW solar|Private note/).count(),0)
    const report = page.waitForEvent('download')
    await button('Export redacted case').click()
    assert.equal(await (await report).failure(),null)
    const exported = JSON.parse(readFileSync(await (await report).path(), 'utf8'))
    assert.deepEqual(exported.impact.blockedOrders, [blockedId])
    assert.equal(exported.impact.holdActive, false)
    await capture('auditor')
    if (process.env.CAPTURE_TOUR) {
        // Only export allowlisted synthetic values from this drill's disposable cluster.
        const db = database.createStore(pg.connectionString)
        try {
            const {rows:[order]} = await db.pool.query(
                `SELECT run_id,(request->>'step')::int AS step,receipt->>'status' AS status
                 FROM trade_intents WHERE command_id=$1 AND request->>'nodeId'='0'`,[blockedId])
            assert.equal(order.status,'rejected')
            const run = order.run_id
            const {rows:[sale]} = await db.pool.query(`
                SELECT step,delivery_id AS "deliveryId",o.amount_in::int AS wh,amount_out::int AS credit,
                    fee_amount::int AS fee FROM orders o JOIN fills USING(run_id,command_id)
                WHERE run_id=$1 AND node_id=0 AND side='energy_to_stable' AND o.amount_in=100
                AND actor LIKE 'prosumer:%' ORDER BY step LIMIT 1`,[run])
            assert.ok(sale)
            const {rows:events} = await db.pool.query(`
                SELECT h.seq::int,action,split_part(actor,':',1) AS role,
                  (SELECT max(step) FROM ticks WHERE run_id=$1 AND observed_at<=h.at) AS step
                FROM case_history h JOIN incidents i ON i.id=h.incident
                WHERE run_id=$1 AND node_id=0 AND device='roof-01' ORDER BY h.seq`,[run])
            const {rows:readings} = await db.pool.query(`SELECT generation_kw AS kw FROM readings
                WHERE run_id=$1 AND device_id='roof-01' ORDER BY sequence`,[run])
            const {rows:ticks} = await db.pool.query(`SELECT payload FROM ticks
                WHERE run_id=$1 AND step BETWEEN $2 AND $3 ORDER BY step`,
                [run, Math.max(1,sale.step-4),events.at(-1).step])
            const frames = ticks.map(({payload:t})=>[t.step,t.episodeStep,t.feeBps,
                ...t.nodes.slice().sort((a,b)=>a.nodeId-b.nodeId).flatMap(n=>[n.generationKW,n.loadKW,n.socPct])])
            const fixture = {version:1,run,seed:parseInt(run.slice(0,8),16)%2**31,sale,
                rejected:{commandId:blockedId,step:order.step},readings:readings.map(r=>r.kw),events,frames}
            const {validate} = await import('../src/tour.mjs')
            validate(fixture)
            writeFileSync(process.env.CAPTURE_TOUR,JSON.stringify(fixture)+'\n')
        } finally { await db.close() }
    }
    if (process.env.DEMO_FRAMES) {
        await button('Sign out').click()
        await login('lab_runner', users.find(u=>u.role==='lab_runner').password)
        await page.getByText(/Security replay:/).evaluate(el=>el.scrollIntoView({block:'center'}))
        await capture('comparison')
    }
    console.log('PASS hold, rejected household sale, reconciliation, release and redacted order ID')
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
