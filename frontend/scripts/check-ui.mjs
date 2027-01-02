// End-to-end Phase 2 UI verification against stubbed edge cases and optional live stack.
// Run from repo root after `npm run build --prefix frontend`:
//   node frontend/scripts/check-ui.mjs [--live-url http://127.0.0.1:18080] [--capture-dir docs/evidence/phase-2]
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { listenBrowser } from './browser-port.mjs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { quoteSwapInt } from '../../shared/market.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(import.meta.url)
const { Server } = require(path.join(root, 'backend', 'node_modules', 'socket.io'))
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixtures', 'tick-v1.json'), 'utf8'))
const distDir = path.join(root, 'frontend', 'dist')

const args = process.argv.slice(2)
const flag = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const liveUrl = flag('--live-url')
const captureDir = flag('--capture-dir') ? path.resolve(root, flag('--capture-dir')) : null
if (captureDir) fs.mkdirSync(captureDir, { recursive: true })

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
}

function browserPath() {
  for (const candidate of [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  throw new Error('No Chromium-based browser found; set CHROME_PATH')
}

function makeTick(step, { runId = 'stub-run', soc = null, slash = [] } = {}) {
  const now = Date.now()
  const base = structuredClone(fixture)
  if (soc !== null) {
    base.nodes.forEach(n => { n.socPct = n.battery_soc = soc })
    base.batterySoc = soc
  }
  return {
    ...base,
    physicsVersion: '3.1',
    runId,
    step,
    eventId: `${runId}:${step}`,
    episode: Math.ceil(step / 48),
    episodeStep: (step - 1) % 48 + 1,
    timestamp: now,
    observedAt: new Date(now).toISOString(),
    receivedAt: new Date(now).toISOString(),
    simTime: new Date(Date.UTC(2000, 0, 1) + (step - 1) * 1800000).toISOString(),
    hour: ((step - 1) % 48) / 2,
    events: slash,
    slashEvents: slash,
    source: 'engine',
  }
}

async function startStubServer() {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    if (reqPath === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ status: 'ok', gateway: 'stub', authRequired: false }))
    }
    if (reqPath === '/market-state') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify(makeTick(1)))
    }
    const safe = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '')
    let filePath = path.join(distDir, safe === path.sep ? 'index.html' : safe)
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html')
    }
    const ext = path.extname(filePath)
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
    fs.createReadStream(filePath).pipe(res)
  })
  const io = new Server(server, { transports: ['websocket'] })
  await listenBrowser(server)
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url,
    io,
    close: () => new Promise(resolve => {
      io.close()
      server.closeAllConnections?.()
      server.close(resolve)
    }),
  }
}

async function checkTour(browser) {
  const stub=await startStubServer()
  const page=await browser.newPage({viewport:{width:1280,height:720},reducedMotion:'reduce'})
  const errors=[]
  page.on('pageerror', e=>errors.push(e.message))
  page.on('request',r=>{if(r.method()!=='GET')errors.push(r.method()+' '+r.url())})
  try {
    await page.goto(stub.url+'/tour')
    await page.locator('.district canvas').waitFor({timeout:15000})
    assert.equal(await page.locator('[data-pin]:enabled').count(),15)
    await page.getByRole('button',{name:'Inspect household 12'}).click()
    await page.locator('.home-data').getByText('Household 12').waitFor()
    const time=page.getByRole('slider')
    const jump=async s=>time.fill(String(s))
    for(const [second,text] of [[0,'30 minutes'],[12,'Receipt dlv-'],[25,'28 kW'],[38,'held new settlements'],
      [44,'Rejected ·'],[52,'Release denied'],[59,'signed reading'],[66,'verified calibration'],[78,'DDPG']]){
      await jump(second)
      await page.locator('.story').getByText(text).first().waitFor({timeout:4000})
      assert.equal((await page.locator('[data-pin="0"]').innerText()).includes('🔒'),second>=38&&second<66)
    }
    await time.press('Home')
    await page.getByRole('button',{name:'Play replay'}).click()
    await page.waitForFunction(()=>document.querySelector('input[type=range]').valueAsNumber>0)
    await page.getByRole('button',{name:'Pause replay'}).click()
    await page.getByRole('button',{name:'List view'}).click()
    await page.locator('.node-list').waitFor()
    assert.deepEqual(errors,[])
    console.log('PASS 3D incident replay, all chapters, keyboard seek, playback, no writes')
  } finally {
    await page.close()
    await stub.close()
  }
}

async function checkFallback(browser) {
  const stub = await startStubServer()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.route('https://fonts.googleapis.com/**', route => route.abort())
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...options) {
        return type.startsWith('webgl') ? null : original.call(this, type, ...options)
      }
    })
    const scripts = []
    page.on('request', request => {
      if (request.resourceType() === 'script') scripts.push(new URL(request.url()).pathname)
    })
    await page.goto(stub.url + '/comparison')
    await page.getByText('Controlled experiments').waitFor({timeout:10000})
    assert.equal(scripts.some(path => /\/(three-core|three-renderer|ethers|recharts|market-chart)-/.test(path)), false,
      'Comparison must not fetch 3D, chain or trading bundles')
    await page.setViewportSize({width:390,height:844})
    await page.goto(stub.url+'/tour')
    const homes=page.locator('.node-list button')
    await homes.first().waitFor()
    assert.equal(await homes.count(),15)
    await homes.last().press('Enter')
    await page.locator('.home-data').getByText('Household 14').waitFor()
    assert.equal(await page.locator('.tour').evaluate(el=>el.scrollWidth<=el.clientWidth),true)
    await page.setViewportSize({width:1280,height:800})
    stub.io.on('connection', socket => socket.emit('simulation_tick', makeTick(1, { soc: 0 })))
    await page.goto(stub.url + '/overview')
    const list = page.getByRole('region', { name: 'Household list' })
    await list.waitFor({timeout:10000})
    assert.equal(await list.getByRole('link').count(), 15)
    await page.setViewportSize({width:390,height:844})
    await page.getByRole('main', {name:'Incident replay'}).waitFor()
    scripts.length = 0
    await page.reload()
    await page.getByText('Capacity alert', { exact: true }).waitFor()
    const { timeline } = JSON.parse(fs.readFileSync(path.join(root, 'docs/evidence/case.json'), 'utf8'))
    const order = timeline.find(entry => entry.action === 'blocked').orders[0]
    for (const title of ['Settlement hold', 'Order rejected', 'Release denied', 'Calibration verified']) {
      await page.getByRole('button', { name: 'Next step' }).click()
      await page.getByRole('heading', { name: title }).waitFor()
      if (title === 'Order rejected') {
        await page.getByText('Order “' + order.command_id + '” was ' + order.status).waitFor()
      }
    }
    await page.getByRole('button', { name: 'Start over' }).click()
    await page.getByText('Capacity alert', { exact: true }).waitFor()
    assert.equal(scripts.some(path => /three-core|three-renderer|market-chart/.test(path)), false)
    assert.equal(await list.count(), 0)
    await page.setViewportSize({width:1280,height:800})
    const link = list.getByRole('link').last()
    await link.focus()
    await page.keyboard.press('Enter')
    await page.waitForURL('**/node/14')
    await page.getByTestId('node-reading').waitFor()
    assert.deepEqual(errors, [])
    console.log('PASS offline comparison, unavailable WebGL, mobile guard and keyboard household navigation')
  } finally {
    await page.close()
    await stub.close()
  }
}

async function checkReplay(browser) {
  const stub = await startStubServer()
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  try {
    const runs = ['first', 'second'].map(runId => ({runId, tickCount:0, fillCount:0}))
    const events = Array.from({length:51}, (_, index) => ({
      sequence:index+1, eventId:'history-' + (index+1), source:index ? 'market' : 'engine',
    }))
    await page.route('**/storage-status', route => route.fulfill({json:{configured:true, healthy:true}}))
    await page.route('**/history/runs', route => route.fulfill({json:{runs}}))
    let attempt = 0
    await page.route('**/history/replay/*', route => {
      const second = route.request().url().endsWith('/second')
      if (second && ++attempt === 1) return route.fulfill({status:503})
      return route.fulfill({json:second && attempt > 2
        ? {run:runs[1], ticks:[], events:[{eventId:'recovered'}]}
        : {run:runs[0], ticks:[], events, sequenceGaps:[{from:52,to:53}]}})
    })
    await page.goto(stub.url + '/replay')
    await page.getByTestId('replay-gap-banner').waitFor({timeout:10000})
    assert.equal(await page.locator('tbody tr').count(), 50)
    await page.getByRole('button', {name:'Next events'}).click()
    await page.getByText('history-51').waitFor()
    await page.getByLabel('Source filter').selectOption('engine')
    await page.getByText('history-1', {exact:true}).waitFor()
    await page.getByLabel('Select run').selectOption('second')
    for (let i=0; i<2; i++) {
      const retry = page.getByRole('button', {name:'Retry replay'})
      await retry.waitFor()
      assert.equal(await page.locator('tbody tr').count(), 0)
      assert.equal(await page.getByText(/Export JSON/).count(), 0)
      assert.equal(await page.getByTestId('replay-gap-banner').count(), 0)
      await retry.click()
    }
    await page.getByText('recovered', {exact:true}).waitFor()
    assert.deepEqual(errors, [])
    console.log('PASS replay pagination, filtering, failed and mismatched runs, retry')
  } finally {
    await page.close()
    await stub.close()
  }
}

async function runStubChecks(browser) {
  const stub = await startStubServer()
  let socketRef = null
  let acknowledgeCloud
  let heartbeat
  let step = 22
  const receivedCommands = []
  stub.io.on('connection', socket => {
    socketRef = socket
    for (const type of ['cloud_cover', 'peak_demand', 'malicious_actor', 'delivery_fail', 'reset']) {
      socket.on(`chaos:${type}`, (payload, ack) => {
        receivedCommands.push({ type, payload })
        if (type === 'cloud_cover') {
          // Hold the reply until the browser has actually rendered Requested.
          acknowledgeCloud = () => ack({
            status: 'injected', event: type, commandId: payload.commandId,
            runId: payload.expectedRunId, effectiveStep: step + 1,
          })
        } else {
          ack({ status: 'rejected', reason: 'Run changed or incompatible', commandId: payload.commandId })
        }
      })
    }
  })

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  // Keep browser verification independent of external fonts and CDNs.
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }))
  const errors = []
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })

  try {
    await page.goto(stub.url, { waitUntil: 'domcontentloaded' })
    await page.getByTestId('feed').waitFor({ state: 'visible', timeout: 10000 })
    // Wait for IntroScreen animation to clear so elements are clickable.
    await page.waitForTimeout(3300)
    for (let i = 0; i < 30 && !socketRef; i++) await page.waitForTimeout(100)
    assert.ok(socketRef, 'Browser did not connect to stub Socket.IO server')

    // 1. Worked check: 15 households at 0% charge -> 0 of 15 healthy & matching node 0.
    const emptyTick = makeTick(1, { soc: 0 })
    socketRef.emit('simulation_tick', emptyTick)
    await page.getByTestId('identity').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('feed').filter({ hasText: 'Stale' }).waitFor()
    const overviewText = await page.locator('main').innerText()
    assert.match(overviewText, /0 of 15 healthy/)
    assert.match(overviewText, /0%/)
    assert.match(overviewText, /Telemetry only/)
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'zero-soc.png') })
    await page.getByTestId('node-zero').click()
    await page.getByTestId('node-reading').waitFor({ state: 'visible', timeout: 5000 })
    const zeroNodeText = await page.getByTestId('node-reading').innerText()
    assert.match(zeroNodeText, /7\.82 kW solar · 1\.27 kW load · 0\.00% charge/i)
    console.log('PASS worked check: 15 empty batteries -> 0 of 15 healthy and node #0 matches')

    // 2. Duplicate, gap, and out-of-order: 19, 20 (slash), 20 (dup slash), 22, 21.
    await page.getByRole('link', { name: 'ZK Terminal' }).click()
    const slash = [{ node: '0xNode_0', penalty_usdc: 12.5 }]
    for (const [step, withSlash, fee] of [[19, false, 1.2], [20, true, 1.5], [20, true, 4.99], [22, false, 1.8], [21, false, 4.5]]) {
      const t = makeTick(step, { runId: 'seq-run', slash: withSlash ? slash : [] })
      t.swapFee = fee
      t.feeBps = Number((fee * 100).toFixed(1))
      socketRef.emit('simulation_tick', t)
      if (withSlash) {
        socketRef.emit('grid_event', {
          id: `${t.eventId}:slash:0`,
          runId: t.runId,
          type: 'SLASH',
          timestamp: t.timestamp,
          message: 'Simulated penalty · 0xNode_0 · 12.5 USDC',
        })
      }
      if (step === 19 || (step === 20 && fee === 1.5) || step === 22) {
        await page.getByTestId('identity').filter({ hasText: 'Step ' + step }).waitFor({ timeout: 5000 })
      }
    }
    // Socket.IO delivers in order. Seeing this status proves the browser
    // processed the late step 21 before we assert that it stayed on 22.
    socketRef.emit('feed_status', { reason: 'End of sequence' })
    await page.getByText('End of sequence', { exact: false }).first().waitFor()
    const idText = await page.getByTestId('identity').innerText()
    assert.equal(idText, 'Episode 1 · Step 22')
    const headerText = await page.locator('body').innerText()
    assert.match(headerText, /Missing steps 21–21/)
    const penaltyText = await page.getByTestId('penalty-events').innerText()
    assert.equal((penaltyText.match(/Simulated penalty · 0xNode_0/g) || []).length, 1)
    await page.getByRole('link', { name: 'AMM Floor' }).click()
    await page.getByRole('button', { name: /Execute/i }).click()
    await page.getByText(/Fee 1\.80%/).first().waitFor()
    assert.match(await page.locator('main').innerText(), /Fee 1\.80%/)
    assert.doesNotMatch(await page.locator('main').innerText(), /4\.99%|4\.50%/)
    await page.getByRole('link', { name: 'ZK Terminal' }).click()
    console.log('PASS sequence guard: 19,20,20,22,21 kept Step 22, surfaced gap 21 and rejected duplicate/late fee samples')

    // 3. Command lifecycle: requested -> acknowledged, then rejected.
    // Maintain the real cadence while the browser opens the panel. On a slow
    // renderer, a single sample can expire before the first click completes.
    const advance = () => socketRef.emit('simulation_tick', makeTick(++step, { runId: 'seq-run' }))
    advance()
    heartbeat = setInterval(advance, 500)
    // Exercise a panel interaction that takes longer than one stale window.
    await page.waitForFunction(() => {
      const identity = document.querySelector('[data-testid="identity"]')?.textContent
      return Number(identity?.match(/Step (\d+)/)?.[1]) >= 27
    })
    await page.getByRole('button', { name: /Admin/i }).click()
    await page.getByRole('button', { name: /Cloud Cover/i }).click()
    await page.getByRole('status').filter({ hasText: 'Requested' }).waitFor()
    for (let i = 0; i < 50 && !acknowledgeCloud; i++) await page.waitForTimeout(10)
    assert.ok(acknowledgeCloud, 'Missing cloud command')
    const effective = step + 1
    acknowledgeCloud()
    await page.getByRole('status').filter({ hasText: 'injected for step ' + effective }).waitFor()
    await page.getByRole('button', { name: /Peak Demand/i }).click()
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent?.includes('Rejected · Run changed or incompatible'))
    assert.equal(receivedCommands.length, 2)
    assert.ok(receivedCommands.every(c => c.payload.commandId && c.payload.expectedRunId === 'seq-run'))
    console.log('PASS command lifecycle: requested -> acknowledged and explicit rejection')

    // 4. Incomplete tick keeps last valid record visible and marks feed stale.
    clearInterval(heartbeat)
    const bad = makeTick(step + 1, { runId: 'seq-run' })
    bad.nodes = []
    socketRef.emit('simulation_tick', bad)
    await page.getByTestId('feed').filter({ hasText: 'Stale' }).waitFor()
    assert.equal(await page.getByTestId('identity').innerText(), `Episode ${Math.ceil(step / 48)} · Step ${step}`)
    assert.match(await page.locator('body').innerText(), /Invalid telemetry/)
    assert.equal(await page.getByRole('button', { name: /Cloud Cover/i }).isDisabled(), true)
    await page.getByRole('button', { name: /Admin/i }).click()
    await page.waitForTimeout(250)
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'stale.png') })
    console.log('PASS incomplete tick: last complete step retained, marked Stale, actions disabled')

    // A wrong-source packet cannot consume a cursor position or retire seq-run.
    socketRef.emit('simulation_tick', { ...makeTick(step + 1), source: 'mock' })
    advance()
    await page.getByTestId('identity').filter({ hasText: 'Step ' + step }).waitFor()
    console.log('PASS mixed-source rejection and recovery without reconnect')

    // Neither a delayed engine observation nor a queued gateway packet is live.
    for (const [offset, gatewayOffset, reason] of [
      [-60000, 0, 'Stale engine observation'], [-60000, -60000, 'Stale engine observation'],
      [60000, 0, 'Check clock synchronization'], [0, 60000, 'Check clock synchronization'],
    ]) {
      const frame = makeTick(step + 1, { runId: 'seq-run' })
      frame.timestamp += offset
      frame.observedAt = new Date(frame.timestamp).toISOString()
      frame.receivedAt = new Date(Date.parse(frame.receivedAt) + gatewayOffset).toISOString()
      socketRef.emit('simulation_tick', frame)
      await page.getByText(reason, { exact: false }).first().waitFor()
      assert.equal(await page.getByTestId('feed').innerText(), '● Stale')
      assert.ok((await page.getByTestId('identity').innerText()).endsWith('Step ' + step))
      advance()
      await page.getByTestId('identity').filter({ hasText: 'Step ' + step }).waitFor()
      assert.equal(await page.getByTestId('feed').innerText(), '● Live')
    }
    console.log('PASS delayed observations, delivery delay, clock skew and recovery')

    // 5. Watchdog staleness after >3 missed intervals (1500 ms).
    advance()
    await page.getByTestId('identity').filter({ hasText: 'Step ' + step }).waitFor()
    assert.equal(await page.getByTestId('feed').innerText(), '● Live')
    await page.getByTestId('feed').filter({ hasText: 'Stale' }).waitFor({ timeout: 3000 })
    assert.equal(await page.getByTestId('feed').innerText(), '● Stale')
    assert.match(await page.locator('body').innerText(), /No new step/)
    console.log('PASS freshness watchdog: marked Stale after missing 3 intervals')

    // 6. Source isolation: mock and replay, plus trade unavailable on AMM page.
    await page.getByLabel('Data source').selectOption('mock')
    await page.getByTestId('feed').filter({ hasText: 'Mock' }).waitFor()
    assert.equal(await page.getByTestId('feed').innerText(), '● Mock')
    assert.match(await page.locator('body').innerText(), /Gateway off/)
    await page.getByRole('link', { name: 'AMM Floor' }).click()
    await page.getByRole('button', { name: /Execute/i }).click()
    assert.equal(await page.getByRole('button', { name: /Live engine required/i }).isDisabled(), true)
    assert.match(await page.locator('main').innerText(), /Simulated local swap · not on-chain/i)

    await page.getByLabel('Data source').selectOption('replay')
    await page.getByTestId('feed').filter({ hasText: 'Replay' }).waitFor()
    assert.equal(await page.getByTestId('feed').innerText(), '● Replay')
    assert.equal(await page.getByTestId('identity').innerText(), 'Episode 1 · Step 24')
    await page.getByRole('button', { name: /Execute/i }).click()
    const replayQuote = quoteSwapInt({
      energyReserveWh: fixture.energyWh,
      stableReserveMinor: fixture.stableMinor,
      side: 'stable_to_energy',
      amountIn: 10_000_000n,
      feeBps: Math.max(10, Math.min(500, Math.round(fixture.feeBps))),
    })
    assert.equal(replayQuote.ok, true)
    const expectedOut = `${BigInt(replayQuote.amountOut) / 1000n}.${(BigInt(replayQuote.amountOut) % 1000n).toString().padStart(3, '0')}`
    assert.equal(await page.getByTestId('swap-quote-out').innerText(), expectedOut)
    assert.equal(await page.getByRole('button', { name: /Live engine required/i }).isDisabled(), true)
    await page.getByRole('link', { name: 'Prosumer' }).click()
    await page.goto(`${stub.url}/node/0`, { waitUntil: 'domcontentloaded' })
    await page.getByTestId('feed').waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(3300)
    await page.getByLabel('Data source').selectOption('replay')
    await page.getByTestId('node-reading').waitFor({ state: 'visible', timeout: 5000 })
    assert.match(await page.getByTestId('node-reading').innerText(), /7\.82 kW solar · 1\.27 kW load · 100\.00% charge/i)
    assert.match(await page.locator('main').innerText(), /Portfolio unavailable for this source/)
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'replay-node-zero.png'), animations: 'disabled' })
    console.log('PASS source isolation: mock/replay labeled, trading unavailable, replay node #0 exact')

    assert.deepEqual(errors, [], `Browser errors: ${errors.join('\n')}`)
  } catch (error) {
    // The stub has only synthetic state. Keep diagnostic output limited to
    // the feed status, sequence and clock warning on slow browser runners.
    console.error('Stub error:', error.message)
    console.error('Stub header:', await page.getByTestId('feed').evaluate(el => el.parentElement?.innerText).catch(() => 'unavailable'))
    throw error
  } finally {
    clearInterval(heartbeat)
    await page.close()
    await stub.close()
  }
}

async function runLiveChecks(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  // Keep browser verification independent of external fonts and CDNs.
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }))
  // Chromium also logs an HTTP error when we pass through the verified
  // quote rejection below. Account for it once, only on that endpoint.
  const tradeUrl = new URL('/execute-trade', url).href
  let expectedRejections = 0
  const errors = []
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`))
  page.on('console', msg => {
    if (expectedRejections > 0 && msg.type() === 'error' && msg.location().url === tradeUrl &&
        /^Failed to load resource: the server responded with a status of 422\b/.test(msg.text())) {
      expectedRejections--
      return
    }
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    await page.getByTestId('identity').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(3500)
    assert.equal(await page.getByTestId('feed').innerText(), '● Live')
    assert.match(await page.locator('body').innerText(), /Gateway connected/)
    const zeroCard = await page.getByTestId('node-zero').innerText()
    assert.match(zeroCard, /Inspect node #0/)
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'after.png') })

    // Verify step advances in live UI.
    const stepBefore = Number((await page.getByTestId('identity').innerText()).match(/Step (\d+)/)?.[1])
    await page.waitForFunction(
      prev => Number(document.querySelector('[data-testid="identity"]')?.textContent?.match(/Step (\d+)/)?.[1]) > prev,
      stepBefore,
      { timeout: 6000 },
    )

    // Verify command ack and reset against the real engine.
    await page.getByRole('button', { name: /Admin/i }).click()
    await page.getByRole('button', { name: /Cloud Cover/i }).click()
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent?.includes('cloud cover · injected'))
    await page.getByRole('button', { name: /Reset/i }).click()
    await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent?.includes('reset · cleared'))
    await page.getByRole('button', { name: /Admin/i }).click()

    // Navigate to AMM Execute tab and run a simulated swap against the live engine.
    await page.getByRole('link', { name: 'AMM Floor' }).click()
    await page.getByRole('button', { name: /Execute/i }).click()
    await page.getByTestId('swap-quote-out').waitFor({ state: 'visible', timeout: 5000 })
    const liveQuoteOut = Number(await page.getByTestId('swap-quote-out').innerText())
    assert.ok(liveQuoteOut > 0, `Expected positive live swap quote, got ${liveQuoteOut}`)
    // The engine commits, then the gateway loses the response.
    let submissions = 0
    await page.route('**/swap/*', route => route.fulfill({ json: { status: 'unknown' } }), { times: 1 })
    await page.route('**/execute-trade', async route => {
      const server = await route.fetch()
      const body = await server.json()
      if (server.status() === 422 && body.detail?.status === 'rejected' &&
          body.detail.reason === 'Quote terms changed, request a new quote') {
        assert.equal(body.detail.commandId, route.request().postDataJSON().commandId)
        expectedRejections++
        return route.fulfill({ response: server })
      }
      assert.equal(body.status, 'filled', JSON.stringify(body))
      submissions++
      await route.fulfill({ status: 200, json: { status: 'unknown' } })
    })
    // Dispatch can change reserves during the browser round trip. Only a confirmed
    // stale quote permits a fresh submission. Never resubmit a lost acknowledgement.
    for (let attempt = 0; attempt < 3; attempt++) {
      const trade = page.waitForResponse(r => r.url().endsWith('/execute-trade'), { timeout: 8000 })
      await page.getByRole('button', { name: /Execute Simulated Swap/i }).click()
      if ((await trade).status() !== 422) break
      await page.getByRole('status').filter({ hasText: 'Rejected · Quote terms changed' }).waitFor()
    }
    await page.getByRole('status').filter({ hasText: 'Confirmation unknown' }).waitFor({ timeout: 8000 })
    await page.getByText('FILLED ·').first().waitFor({ timeout: 5000 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /Execute/i }).first().click()
    await page.getByRole('button', { name: 'Check original order' }).click({ timeout: 15000 })
    await page.getByRole('status').filter({ hasText: 'recovered' }).waitFor({ timeout: 8000 })
    await page.getByRole('button', { name: 'Acknowledge fill' }).click()
    assert.equal(submissions, 1)
    await page.unroute('**/execute-trade')
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'amm-execute.png') })

    // Navigate to Intelligence page and verify active fallback/approved policy & held-out comparison.
    await page.getByRole('link', { name: 'Intelligence' }).click()
    await page.getByTestId('policy-mode-badge').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('Fixed 134 bps').first().waitFor({ timeout: 5000 })
    await page.getByText('Rule-based').first().waitFor({ timeout: 5000 })
    await page.getByText('recommend_fee_only', { exact: true }).waitFor({ timeout: 8000 })
    await page.getByTestId('policy-outcome').filter({ hasText: 'Measured unmet' }).waitFor({ timeout: 5000 })
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'intelligence.png') })

    // Display a delayed actor's effective decision, never its configured mode.
    await page.route('**/policy-status', async route => {
      const status = await (await route.fetch()).json()
      const reason = 'inference_latency_exceeded'
      await route.fulfill({ json: {
        ...status, loadedModel: 'test-actor', policyMode: 'fallback_baseline',
        modelVersion: 'baseline-134bps', fallbackReason: reason, lastFeeBps: 134,
        lastDecision: { ...status.lastDecision, mode: 'fallback_baseline', reason, latencyMs: 21, feeBps: 134 },
      } })
    })
    await page.getByText('inference_latency_exceeded').waitFor({ timeout: 8000 })
    assert.match(await page.getByTestId('policy-mode-badge').innerText(), /Fallback.*baseline-134bps/i)
    assert.equal(await page.getByTestId('policy-fee-fraction').innerText(), '0.0134')
    await page.unroute('**/policy-status')

    // Navigate to Replay page and verify PostgreSQL or explicit unconfigured state renders.
    await page.getByRole('link', { name: 'Replay' }).click()
    await page.getByTestId('storage-badge').waitFor({ state: 'visible', timeout: 5000 })
    if (captureDir) {
      await page.waitForTimeout(1000)
      await page.screenshot({ path: path.join(captureDir, 'replay.png') })
    }

    // Navigate to node 0 and confirm live node reading renders.
    await page.getByRole('link', { name: 'Overview' }).click()
    await page.getByTestId('node-zero').click()
    await page.getByTestId('node-reading').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForTimeout(1200)
    assert.match(await page.getByTestId('node-reading').innerText(), /kW solar · .* kW load · .* charge/i)
    if (captureDir) await page.screenshot({ path: path.join(captureDir, 'node-zero.png') })

    assert.deepEqual(errors, [], `Live browser errors: ${errors.join('\n')}`)
    console.log('PASS live stack UI: Live feed, step advance, cloud_cover ack, reset ack, swap recovery after reload, delayed policy fallback, node #0 view')
  } finally {
    await page.close()
  }
}

const browser = await chromium.launch({
  executablePath: browserPath(),
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})
try {
  await checkTour(browser)
  await checkFallback(browser)
  await checkReplay(browser)
  await runStubChecks(browser)
  if (liveUrl) await runLiveChecks(browser, liveUrl)
} finally {
  await browser.close()
}
