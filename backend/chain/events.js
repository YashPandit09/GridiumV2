const fs = require('node:fs')
const path = require('node:path')

// All calls and balance comparisons refer to the same block.
async function indexChain(manifest, rpc, file) {
    if (manifest.version !== 1 || manifest.chainId !== 31337 ||
        Number(await rpc('eth_chainId',[])) !== manifest.chainId) throw Error('Chain mismatch')
    const anchor = await rpc('eth_getBlockByNumber',['0x'+manifest.block.toString(16),false])
    if (anchor?.hash !== manifest.blockHash) throw Error('Deployment mismatch')
    const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null
    if (cache && cache.deployment !== manifest.blockHash) throw Error('Checkpoint deployment mismatch')
    if (cache && (await rpc('eth_getBlockByNumber',[cache.height,false]))?.hash !== cache.hash) throw Error('Checkpoint mismatch')
    const block = await rpc('eth_getBlockByNumber',['latest',false])
    const {AegisAMM:amm,EnergyToken:token} = manifest.contracts
    const read = async (to,data) => BigInt(await rpc('eth_call',[{to,data},block.number])).toString()
    const {calls} = manifest
    if (manifest.ids.energy!==1 || manifest.ids.stable!==0 || manifest.checks.length!==8) throw Error('Manifest mismatch')
    await Promise.all(manifest.checks.map(async check=>{
        if(await read(check.to,check.data)!==check.expected) throw Error('Role or token mismatch')
    }))
    const [energyWh,stableMinor,actualEnergy,actualStable,feeBps] = await Promise.all([
        read(amm,calls.energy),read(amm,calls.stable),read(token,calls.energyBalance),read(token,calls.stableBalance),read(amm,calls.fee)])
    if (energyWh!==actualEnergy || stableMinor!==actualStable) throw Error('Pool custody mismatch')
    const from = cache ? Number(cache.height)+1 : manifest.block
    const logs = from > Number(block.number) ? [] : await rpc('eth_getLogs',[{address:amm,fromBlock:'0x'+from.toString(16),toBlock:block.number}])
    const events = {...cache?.events}
    for (const log of logs) {
        const key = manifest.chainId+'/'+log.transactionHash+'/'+Number(log.logIndex)
        events[key] = {type:manifest.topics[log.topics[0]],transactionHash:log.transactionHash,index:Number(log.logIndex),block:log.blockNumber}
    }
    for (const event of Object.values(events)) {
        if (event.receipt || !['SwapEnergyForStable','SwapStableForEnergy'].includes(event.type)) continue
        const receipt = await rpc('eth_getTransactionReceipt',[event.transactionHash])
        if (receipt?.status!=='0x1' || receipt.blockNumber!==event.block ||
            !receipt.logs.some(log=>Number(log.logIndex)===event.index &&
                log.address.toLowerCase()===amm.toLowerCase() && manifest.topics[log.topics[0]]===event.type))
            throw Error('Unconfirmed swap')
        event.receipt = receipt
    }
    const result = {deployment:manifest.blockHash,height:block.number,hash:block.hash,chainId:31337,
        energyWh,stableMinor,feeBps,roles:manifest.wallets,events,revision:manifest.revision}
    fs.writeFileSync(file+'.tmp',JSON.stringify(result))
    fs.renameSync(file+'.tmp',file)
    return result
}
function mountChain(app,guard) {
    const manifestPath = process.env.LOCAL_CHAIN_MANIFEST || path.resolve(__dirname,'../../ai-engine/deployment.json')
    let pending
    app.get('/chain/proof',guard('history:read'),(_req,res)=>{
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath))
            if (manifest.version!==1 || manifest.chainId!==31337 || !manifest.proof) throw Error()
            res.set('Cache-Control','no-store').json(manifest)
        } catch {res.status(503).json({error:'Proof deployment unavailable'})}
    })
    app.get('/chain/local',guard('history:read'),async (_req,res)=>{
        try {
            if (!pending) {
                const manifest = JSON.parse(fs.readFileSync(manifestPath))
                const rpc = async(method,params)=>{
                    const reply = await fetch('http://127.0.0.1:8545',{method:'POST',headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(3500)})
                    const data = await reply.json()
                    if (!reply.ok || data.error) throw Error('Chain unavailable')
                    return data.result
                }
                pending = indexChain(manifest,rpc,manifestPath+'.index-'+manifest.blockHash).then(result=>{
                    for (const name of ['phase-13-regression.json','phase-11-regression.json','phase-10-settlement.json']) {
                        const reportPath = path.resolve(__dirname,'../../docs/evidence',name)
                        if (!fs.existsSync(reportPath)) continue
                        const report = JSON.parse(fs.readFileSync(reportPath,'utf8'))
                        if (report.manifest.revision===result.revision && report.receipt.status==='0x1') {
                            result.test = {compiler:report.compiler,swap:report.receipt.transactionHash,
                                afterSwap:report.swapped.stableMinor,afterPenalty:report.resolved.stableMinor}
                            break
                        }
                    }
                    return result
                }).finally(()=>{pending=null})
            }
            res.json(await pending)
        } catch {res.status(503).json({error:'Local settlement unavailable or unreconciled'})}
    })
}
module.exports = {indexChain,mountChain}
