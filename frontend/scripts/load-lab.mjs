// Run from the repository root with PYTHON and CHROME_PATH set.
import {chromium} from 'playwright-core'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {readFileSync,appendFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import postgres from '../../backend/db/pg_local.js'
import database from '../../backend/db/store.js'
import market from '../../backend/market/portfolio.js'

async function port(){
    const server=createServer().listen(0,'127.0.0.1')
    await once(server,'listening')
    const value=server.address().port
    server.close()
    await once(server,'close')
    return String(value)
}

const python=process.env.PYTHON||'python', children=[]

const smoke=process.argv.includes('--smoke')
const folder=smoke?'reports/smoke':'reports/load-'+Date.now()
mkdirSync(folder,{recursive:true})
// --recheck repeats only warmup and endurance, into a separate file.
const recheck=process.argv.includes('--recheck')
const file=folder+(recheck?'/load-recheck.ndjson':'/load.ndjson')
writeFileSync(file,'',{flag:smoke?'w':'wx'})
const pg=await postgres.startTempPostgres()
const store=database.createStore(pg.connectionString)
const log=row=>appendFileSync(file,JSON.stringify(row)+'\n')
let chrome, stopped=false, tier='warmup'
function start(exe,args,env=process.env,stdio='ignore'){
    const proc=spawn(exe,args,{env,stdio,windowsHide:true})
    children.push(proc)
    return proc
}
try{
    const ai=await port(),gateway=await port(),base='http://127.0.0.1:'+gateway
    const user={username:'viewer',userId:'viewer',role:'operator',nodeId:null,password:randomBytes(24).toString('hex')}
    const common={...process.env,AUTH_REQUIRED:'1',ENGINE_SHARED_SECRET:randomBytes(32).toString('hex'),
        GRIDIUM_JOURNAL:pg.tmpRoot+'/load.sqlite',AI_PORT:ai,ENABLE_ONLINE_LEARNING:'0'}
    const engine=start(python,['ai-engine/main.py'],common)
    const server=start(process.execPath,['backend/index.js'],{...common,DATABASE_URL:pg.connectionString,
        PORT:gateway,GATEWAY_HOST:'127.0.0.1',AI_ENGINE_URL:'http://127.0.0.1:'+ai,
        ALLOWED_ORIGINS:base,SERVE_STATIC:'true',LAB_USERS_JSON:JSON.stringify([user])},['ignore','ignore','ignore','ipc'])
    for(let i=0;i<150;i++){
        if(await fetch(base+'/health').then(r=>r.json()).then(r=>r.storage==='postgresql').catch(()=>false))break
        await delay(250)
    }
    chrome=await chromium.launchServer({executablePath:process.env.CHROME_PATH,headless:true})
    const browser=await chromium.connect(chrome.wsEndpoint())
    const page=await browser.newPage()
    page.on('pageerror',e=>console.error(e.message))
    page.on('console',m=>console.log(m.text()))
    await page.goto(base+'/health')
    await page.setContent('<main></main>')
    await page.addScriptTag({path:'frontend/node_modules/socket.io-client/dist/socket.io.min.js'})
    await page.addScriptTag({path:'frontend/node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js'})
    await page.evaluate(()=>{
        const chart=window.LightweightCharts.createChart(document.body.appendChild(document.createElement('div')),
            {width:1100,height:420})
        window.axis=chart.timeScale()
        window.candles=chart.addSeries(window.LightweightCharts.CandlestickSeries)
    })
    const roots={engine:engine.pid,gateway:server.pid,browser:chrome.process().pid,
        postgres:Number(readFileSync(pg.dataDir+'/postmaster.pid','utf8').split('\n')[0])}
    const sampler=start(python,['experiments/resources.py',JSON.stringify(roots)],process.env,['ignore','pipe','inherit'])
    createInterface({input:sampler.stdout}).on('line',line=>{
        const sample=JSON.parse(line)
        log({tier,sample})
        if(sample.available<512*1024**2) stopped=true
    })
    async function open(count, resume=false){
        const auth=await fetch(base+'/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
            body:JSON.stringify({username:user.username,password:user.password})})
        if(!auth.ok)throw Error('Login '+auth.status)
        const {token}=await auth.json()
        await page.evaluate(async ({count,token,resume})=>{
            window.clients?.forEach(s=>s.disconnect())
            if(!resume) {
                window.rows=[]
                window.positions=[]
            } else {
                // Force at least one tick to pass with the socket disconnected.
                await new Promise(resolve=>setTimeout(resolve,650))
            }
            const start=window.rows.length
            document.querySelector('main').replaceChildren()
            window.clients=Array.from({length:count},(_,id)=>{
                const el=document.createElement('p')
                document.querySelector('main').append(el)
                const s=window.io({auth:{token,lastTick:window.positions[id]},transports:['websocket'],forceNew:true})
                s.on('connect_error',err=>console.error(err.message))
                for(const event of ['connect','disconnect','connect_error'])s.on(event,()=>window.rows.push([id,event,Date.now()]))
                s.on('simulation_tick',t=>{
                    const now=Date.now(), row=[id,t.step,now,now-t.timestamp,null,s.io.engine.writeBuffer.length]
                    window.positions[id]={runId:t.runId,step:t.step}
                    window.rows.push(row)
                    el.textContent='Viewer '+id+' · '+t.step+' · '+t.price
                    requestAnimationFrame(()=>{row[4]=Date.now()-now})
                })
                return s
            })
            window.startRow=start
        },{count,token,resume})
        await page.waitForFunction(n=>new Set(window.rows.slice(window.startRow).filter(r=>typeof r[1]==='number').map(r=>r[0])).size===n,count,{timeout:8500}).catch(async e=>{
            console.error(await page.evaluate(()=>window.rows.slice(0,3)))
            throw e
        })
    }
    const positions=new Map()
    let replayStep=0
    const tape=[]
    async function flush(){
        const rows=await page.evaluate(()=>window.rows.splice(0))
        const {rows:[q]}=await store.pool.query('SELECT count(*) AS n FROM trade_intents WHERE receipt IS NULL')
        for(const [viewer,step] of rows){
            if(typeof step!=='number')continue
            const prior=positions.get(viewer)
            if(prior!==undefined && step!==prior+1)
                throw Error('Viewer '+viewer+' received step '+step+' after '+prior+' in '+tier)
            positions.set(viewer,step)
        }
        const reply=once(server,'message',{signal:AbortSignal.timeout(5000)})
        server.send('sampleQueues')
        const [queues]=await reply
        if(tier!=='warmup' && ![queues.processingMs,queues.feedAgeMs].every(Number.isFinite))
            throw Error('Gateway timing sample unavailable')
        let replay
        if(tier==='endurance'){
            const {rows:[head]}=await store.pool.query('SELECT run_id,step FROM ticks ORDER BY step DESC LIMIT 1')
            const {rows:batch}=await store.pool.query(`SELECT o.step,o.side,o.status,o.run_id AS "runId",
                o.command_id AS "commandId",o.node_id AS "nodeId",f.delivery_id AS "deliveryId",
                f.amount_in::float8 AS "amountIn",f.amount_out::float8 AS "amountOut",f.fee_amount::float8 AS "feeAmount"
                FROM orders o JOIN fills f USING(run_id,command_id)
                JOIN events e ON e.run_id=o.run_id AND e.type='SWAP' AND e.outcome='filled'
                  AND e.payload->>'commandId'=o.command_id
                WHERE o.run_id=$1 AND o.step>$2 AND o.step<=$3 ORDER BY e.sequence`,[head.run_id,replayStep,head.step])
            tape.push(...market.normalize(batch,head.run_id))
            replayStep=head.step
            const clock=market.START+(head.step-1)*market.HALF_HOUR
            const series=market.candles(tape,clock)
            replay={step:head.step,buckets:series.length,last:series.at(-1).time,receipts:tape.length}
            replay.rendered=await page.evaluate(async bars=>{
                window.candles.setData(bars.map(bar=>({...bar,time:bar.time/1000})))
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
                // The series omits whitespace. Its time axis includes every interval.
                const last=bars.at(-1).time
                const index=window.axis.timeToIndex(last/1000)
                const data=window.candles.data()
                const trades=bars.filter(bar=>bar.close!==undefined)
                if(data.length!==trades.length || data.some((bar,i)=>bar.close!==trades[i].close ||
                    bar.time!==trades[i].time/1000)) throw Error('Candle values diverged')
                return {count:index===null?0:index+1,last}
            },series)
            if(replay.rendered.count!==series.length || replay.rendered.last!==clock)
                throw Error('Rendered candle window diverged '+JSON.stringify(replay))
        }
        log({tier,rows,queues,pending:Number(q.n),at:Date.now(),replay})
    }
    console.log(file)
    log({version:2,browser:browser.version(),node:process.version,started:Date.now()})
    for(const [label,count,seconds] of [['warmup',1,10],['one',1,120],['five',5,300],['fifteen',15,300],['endurance',1,1800]]){
        if(recheck && label!=='warmup' && label!=='endurance')continue
        tier=label
        positions.clear()
        await open(count)
        const start=Date.now(), duration=smoke?3000:seconds*1000
        let renew=start+(smoke?1400:840000)
        log({tier,start,count,duration})
        console.log(label,new Date().toISOString())
        while(Date.now()-start<duration){
            if(stopped||sampler.exitCode!==null)throw Error('Resource limit or sampler failure')
            await delay(Math.min(smoke?500:5000,Math.max(1,start+duration-Date.now())))
            await flush()
            if(label==='endurance' && Date.now()>=renew){
                await open(count,true)
                renew=Date.now()+(smoke?100000:840000)
            }
        }
        // Count and compare the same rows even when a tick commits between reads.
        const {rows}=await store.pool.query('SELECT run_id,command_id,delivery_id,amount_in,amount_out FROM fills')
        const stats={fills:rows.length,commands:new Set(rows.map(r=>JSON.stringify([r.run_id,r.command_id]))).size,
            deliveries:new Set(rows.map(r=>r.delivery_id)).size}
        const state=await fetch('http://127.0.0.1:'+ai+'/internal/terminal',{headers:{'x-gridium-service-key':common.ENGINE_SHARED_SECRET}}).then(r=>r.json())
        const fills=market.normalize(state.fills,state.runId)
        const candles=market.candles(fills,Date.parse(state.clock))
        const byId=new Map(state.fills.map(f=>[f.deliveryId,f]))
        const missing=rows.filter(r=>!byId.has(r.delivery_id)).length
        const inconsistent=rows.filter(r=>{
            const f=byId.get(r.delivery_id)
            return !f||f.commandId!==r.command_id||f.amountIn!==Number(r.amount_in)||f.amountOut!==Number(r.amount_out)
        }).length
        log({tier,end:Date.now(),stats,inconsistent,missing,compared:rows.length,engineFills:fills.length,run:state.runId,
            candles:candles.length,latest:candles.at(-1).time,clock:Date.parse(state.clock)})
        if(inconsistent || missing || stats.commands!==rows.length || stats.deliveries!==rows.length)
            throw Error('Receipt reconciliation failed in '+tier)
    }
}finally{
    await chrome?.kill()
    await store.close()
    for(const child of children.reverse())if(child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),delay(2000)])}
    pg.stop()
}
