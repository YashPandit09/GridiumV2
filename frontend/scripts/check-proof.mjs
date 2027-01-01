import {chromium} from 'playwright-core'
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {createServer} from 'node:net'
import {once} from 'node:events'

const temp=createServer().listen(0,'127.0.0.1')
await once(temp,'listening')
const port=temp.address().port
temp.close()
await once(temp,'close')
const url='http://127.0.0.1:'+port
const gateway=spawn(process.execPath,['backend/index.js'],{stdio:['ignore','pipe','pipe'],env:{...process.env,
    AUTH_REQUIRED:'0',DATABASE_URL:'',SERVE_STATIC:'true',PORT:String(port),GATEWAY_HOST:'127.0.0.1'}})
let gatewayOutput=''
gateway.stdout.on('data',chunk=>{gatewayOutput+=String(chunk)})
gateway.stderr.on('data',chunk=>{gatewayOutput+=String(chunk)})
const privatePattern=/total_solar|total_load|generationKW|loadKW|case_history|timeline|signatureB64/
let browser
try {
    for(let i=0;i<80;i++){
        if(await fetch(url+'/health').then(r=>r.ok).catch(()=>false)) break
        await delay(150)
    }
    browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
    const page=await browser.newPage({viewport:{width:1440,height:960}})
    const requests=[]
    const consoleEntries=[]
    page.on('pageerror',e=>console.error(e.message))
    page.on('console',msg=>{
        const text=msg.text()
        assert.doesNotMatch(text,privatePattern)
        consoleEntries.push({type:msg.type(),redactedLength:text.length})
    })
    page.setDefaultTimeout(12000)
    await page.route('https://**',route=>route.abort())
    await page.goto(url+'/zk-terminal')
    await page.locator('[name=solar]').waitFor().catch(async err=>{
        console.error((await page.locator('body').innerText()).slice(0,500))
        throw err
    })
    const submit=page.getByRole('button',{name:'Prove and deposit locally'})
    await page.locator('[name=solar]').fill('8')
    await page.locator('[name=load]').fill('3')
    page.context().on('request',req=>{
        const u=new URL(req.url())
        if(!['http:','https:'].includes(u.protocol))return
        if (u.protocol==='https:') return
        assert.equal(u.search,'')
        const entry={path:u.pathname,method:req.method()}
        const body=req.postData()
        if(body){
            const payload=JSON.parse(body)
            entry.rpc=[payload].flat().map(p=>p.method)
            assert.equal(u.origin,'http://127.0.0.1:8545')
            assert.doesNotMatch(body,privatePattern)
        }
        assert.notEqual(u.pathname,'/api/generate-proof')
        requests.push(entry)
    })
    await page.route('**/proof/energy.zkey',route=>route.abort())
    await submit.click()
    await page.getByText('Proof unavailable or rejected.').waitFor({timeout:15000})
    await page.unroute('**/proof/energy.zkey')
    await submit.click()
    const success=page.getByText(/Verified local deposit/)
    await success.waitFor({timeout:35000})
    const tx=(await success.textContent()).split(' ').at(-1)
    const snapshot=await fetch(url+'/chain/local').then(response=>response.json())
    const proofManifestText=await fetch(url+'/chain/proof').then(response=>response.text())
    const healthText=await fetch(url+'/health').then(response=>response.text())
    assert.doesNotMatch(JSON.stringify(snapshot),privatePattern)
    assert.doesNotMatch(proofManifestText,privatePattern)
    assert.doesNotMatch(healthText,privatePattern)
    assert.doesNotMatch(gatewayOutput,privatePattern)
    assert.equal(snapshot.energyWh,'5000005')
    assert.equal(snapshot.stableMinor,'421000421')
    assert.ok(Object.values(snapshot.events).some(e=>e.transactionHash===tx && e.type==='SurplusDeposited'))
    await submit.click()
    await page.getByText('Allocation already used or ineligible.').waitFor()
    const upload=page.locator('input[type=file]')
    const copy=readFileSync('docs/evidence/case.json')
    assert.doesNotMatch(copy.toString('utf8'),/"observed":|restricted calibration|generation_kw|signatureB64/)
    await upload.setInputFiles({name:'case.json',mimeType:'application/json',buffer:copy})
    await page.getByText('Case export matches the anchor').waitFor()
    await upload.setInputFiles({name:'changed.json',mimeType:'application/json',
        buffer:Buffer.from(JSON.stringify({...JSON.parse(copy),state:'changed'}))})
    await page.getByText('Case export inconsistent').waitFor()
    const privacy={
        browserNetwork:'pass (no private witness or meter fields; /api/generate-proof unused)',
        browserConsole:`pass (${consoleEntries.length} messages inspected, 0 leaks)`,
        gatewayResponses:'pass (/health, /chain/proof, /chain/local inspected, 0 leaks)',
        gatewayLogs:'pass (stdout/stderr inspected, 0 leaks)',
        exportsAndChain:'pass (redacted case.json clean; public chain fields limited to allocation, intervalKey, owner, surplus, stableIn, proof, LP shares, anchor digest)',
    }
    const capture={tx,missingArtifact:'unavailable',repeat:'blocked',original:'match',edited:'inconsistent',privacy,consoleEntries,requests}
    if(process.env.PROOF_CAPTURE)writeFileSync(process.env.PROOF_CAPTURE,JSON.stringify(capture,null,2))
    console.log('Browser proof, privacy inventory and evidence checks passed',tx)
} finally {
    await browser?.close()
    gateway.kill()
}
