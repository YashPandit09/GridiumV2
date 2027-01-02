// Disposable local demo. Run from the repository root with the Python lab active.
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { port as browserPort } from '../frontend/scripts/browser-port.mjs'
import postgres from '../backend/db/pg_local.js'

async function available(port) {
    const probe = createServer().listen(port, '127.0.0.1')
    await once(probe, 'listening')
    const number = probe.address().port
    probe.close()
    await once(probe, 'close')
    return String(number)
}
if (!existsSync('frontend/dist/index.html')) throw Error('Run npm run build --prefix frontend first')
const test = process.argv.includes('--check')
const port = test ? await browserPort() : await available(Number(process.env.PORT || 18200))
const engine = await browserPort(port)
const url = 'http://127.0.0.1:' + port
const roles = ['prosumer', 'operator', 'admin', 'analyst', 'auditor', 'lab_runner']
const users = roles.map(role => ({role, userId:role, username:role, nodeId:role==='prosumer'?0:null,
    password: randomBytes(18).toString('base64url')}))
const pg = await postgres.startTempPostgres({password:randomBytes(32).toString('hex')})
const children = []
let stop = false
for (const sig of ['SIGTERM','SIGINT']) process.on(sig, () => { stop = true })
try {
    const common = {...process.env, AUTH_REQUIRED:'1', ENGINE_SHARED_SECRET:randomBytes(32).toString('hex'),
        GRIDIUM_JOURNAL:join(pg.tmpRoot,'engine.sqlite'), AI_PORT:engine, AI_HOST:'127.0.0.1',
        ENABLE_ONLINE_LEARNING:'0'}
    const options = {stdio:'ignore', windowsHide:true}
    children.push(spawn(process.env.PYTHON || 'python',['ai-engine/main.py'],{...options,env:common}))
    children.push(spawn(process.execPath,['backend/index.js'],{...options,env:{
        ...common, DATABASE_URL:pg.connectionString, REQUIRE_STORAGE:'1', PORT:port, GATEWAY_HOST:'127.0.0.1',
        SERVE_STATIC:'true', ALLOWED_ORIGINS:url, AI_ENGINE_URL:'http://127.0.0.1:'+engine,
        LAB_USERS_JSON:JSON.stringify(users), GRIDIUM_PUBLIC_DEMO:'1',
    }}))
    function checkChildren() {
        if (children.some(child => child.exitCode !== null || child.signalCode)) throw Error('Demo service stopped')
    }
    const deadline = Date.now() + 90000
    while (!stop) {
        checkChildren()
        if (await fetch(url+'/ready').then(r=>r.ok).catch(()=>false)) break
        if (Date.now()>deadline) throw Error('Demo failed readiness')
        await delay(300)
    }
    if (!stop && test) {
        execFileSync(process.execPath,['scripts/check-demo.mjs',url],{stdio:'inherit'})
    } else if (!stop) {
        const accounts = join(pg.tmpRoot,'accounts.json')
        writeFileSync(accounts,JSON.stringify(users,null,2),{mode:0o600,flag:'wx'})
        console.log('Demo ready',url,'\nTemporary role accounts',accounts)
        console.log('Press Ctrl+C or create an empty file named STOP beside accounts.json to end this session.')
        // Bound disk growth on unattended laptops.
        const end = Date.now() + 2 * 60 * 60 * 1000
        while (!stop && Date.now()<end && !existsSync(join(pg.tmpRoot,'STOP'))) {
            checkChildren()
            await delay(1000)
        }
    }
} finally {
    for (const child of children.reverse()) {
        if (child.exitCode !== null || child.signalCode) continue
        const done = once(child, 'exit')
        child.kill()
        await Promise.race([done,delay(5000,undefined,{ref:false})])
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    }
    pg.stop()
}
