import {chromium} from 'playwright-core'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

async function port(){
    const server=createServer().listen(0,'127.0.0.1')
    await once(server,'listening')
    const number=server.address().port
    server.close()
    await once(server,'close')
    return String(number)
}
const ai=await port(), gateway=await port()
const env={...process.env,AUTH_REQUIRED:'0',DATABASE_URL:'',ENGINE_SHARED_SECRET:'',GRIDIUM_JOURNAL:'',
    SERVE_STATIC:'true',PORT:gateway,GATEWAY_HOST:'127.0.0.1',AI_PORT:ai,AI_ENGINE_URL:'http://127.0.0.1:'+ai}
const services=[spawn(process.env.PYTHON||'python',['ai-engine/main.py'],{env,stdio:'ignore'}),
    spawn(process.execPath,['backend/index.js'],{env,stdio:'ignore'})]
let browser
try{
    const base='http://127.0.0.1:'+gateway
    for(let i=0;i<160;i++){
        if(await fetch(base+'/terminal').then(r=>r.ok).catch(()=>false))break
        await delay(250)
    }
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
    const page=await browser.newPage({viewport:{width:1520,height:1050}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('https://**',route=>route.abort())
    await page.goto(base+'/amm')
    await page.getByText('Risk',{exact:true}).click()
    await page.getByText('Realized volatility').waitFor()
    await page.getByText('Charts',{exact:true}).click()
    const panel=page.getByTestId('terminal')
    await panel.getByText('Simulated AMM depth').waitFor()
    await panel.getByText(/Confirmed fills/).waitFor()
    await panel.locator('summary').first().click()
    await panel.getByText(/Inspect node/).first().waitFor()
    if(process.env.CAPTURE_TERMINAL)await page.screenshot({path:'docs/evidence/phase-12-terminal.png'})
    await page.route('**/terminal',route=>route.abort())
    await panel.getByText(/Stale .*last confirmed/).waitFor()
    await page.unroute('**/terminal')
    await panel.getByText('Simulated AMM depth').waitFor()
    const link=panel.locator('details[open] a').first()
    const target=new URL(await link.getAttribute('href'),base)
    await link.click()
    await page.waitForURL(target.href)
    await panel.locator('details[open]').filter({hasText:target.searchParams.get('fill')}).waitFor()
    const gridLink=panel.locator('details[open] a').filter({hasText:'Show on grid'}).first()
    const gridTarget=new URL(await gridLink.getAttribute('href'),base)
    await gridLink.click()
    await page.waitForURL(gridTarget.href)
    await page.getByTestId('selected-trade-flow').waitFor()
    const flowText=await page.getByTestId('selected-trade-flow').innerText()
    assert.match(flowText,new RegExp('Node #'+gridTarget.searchParams.get('node')))
    assert.match(flowText,gridTarget.searchParams.get('side')==='stable_to_energy'?/Pool → household/:/Household → pool/)
    await page.goto(base+'/amm')
    for(let pass=0;pass<2;pass++){
        if(pass)await page.reload()
        await page.getByText('Worked session',{exact:true}).click()
        await panel.getByText(/Volume 8 kWh/).waitFor()
        await panel.getByText('3.000000',{exact:true}).waitFor()
        await panel.getByText('2.000000',{exact:true}).waitFor()
    }
    for(const name of ['statement','fills']){
        const waiting=page.waitForEvent('download')
        await page.getByRole('button',{name:'Export '+name}).click()
        const file=await waiting
        const value=JSON.parse(readFileSync(await file.path()))
        if(name==='statement')assert.equal(value.account.realizedMinor,2000000)
        else assert.equal(value.length,5)
        if(process.env.CAPTURE_TERMINAL)await file.saveAs('docs/evidence/phase-12-'+name+'.json')
    }
    assert.deepEqual(errors,[])
    console.log('Passed live depth, selected fill, stale/recovery, reload, two exports')
} finally {
    await browser?.close()
    for(const service of services)service.kill()
}
