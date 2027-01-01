const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {ethers} = require('hardhat')
const {deploy} = require('./deploy')
const {evidenceManifest,compareEvidence} = require('../../backend/security/evidence')
const root = path.resolve(__dirname,'../..')
function intervalKey(record) {
    return ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ['string','uint256','string','uint256'],
        [record.runId ?? 'fixture', record.nodeId ?? 0, record.deviceId ?? 'meter', record.interval ?? 0]))
}
function eligible(record, usedIntervals = null) {
    if (record.accepted!==true || record.batteryDelta!==0 || record.losses!==0 || record.priorSale!==0 ||
        !Number.isSafeInteger(record.solar) || !Number.isSafeInteger(record.load) ||
        record.load < 0 || record.solar > 65535 || record.solar <= record.load) throw Error('Ineligible interval')
    const key = intervalKey(record)
    if (usedIntervals) {
        if (usedIntervals.has(key)) throw Error('Interval already allocated')
        usedIntervals.add(key)
    }
    return record.solar-record.load
}
async function setup() {
    const dir = path.join(root,'frontend/public/proof')
    const build = JSON.parse(fs.readFileSync(path.join(dir,'manifest.json')))
    for(const [name,digest] of Object.entries({...build.hashes,'EnergyProofVerifier.sol':build.verifier})) {
        const file = name.endsWith('.sol') ? path.join(__dirname,'../contracts',name) : path.join(dir,name)
        if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==digest) throw Error('Artifact mismatch')
    }
    const verifier = await ethers.deployContract('EnergyProofVerifier')
    await verifier.waitForDeployment()
    const pool = await deploy(verifier.target)
    const {manifest,amm,oracle,trader} = pool
    const record = {accepted:true,solar:8,load:3,batteryDelta:0,losses:0,priorSale:0,runId:'fixture',nodeId:0,deviceId:'meter',interval:24}
    const key = intervalKey(record)
    const expires = (await ethers.provider.getBlock('latest')).timestamp+3600
    await (await amm.connect(oracle).authorizeSurplus(1,trader.address,eligible(record,new Set()),expires,key)).wait()
    const registry = await ethers.deployContract('EvidenceRegistry')
    await registry.waitForDeployment()
    const copy = JSON.parse(fs.readFileSync(process.env.REDACTED_CASE || path.join(root,'docs/evidence/case.json')))
    const reference = evidenceManifest(copy)
    const receipt = await (await registry.anchor(reference.digest)).wait()
    Object.assign(reference,{transactionHash:receipt.hash,custodian:receipt.from,
        timestamp:String(await registry.anchoredAt(reference.digest))})
    const comparison = {original:await compareEvidence(copy,registry,reference),
        edited:await compareEvidence({...copy,state:'edited'},registry,reference),
        missing:await compareEvidence(copy,null,reference)}
    if (comparison.original!=='match'||comparison.edited!=='inconsistent'||comparison.missing!=='unavailable')
        throw Error('Evidence check failed')
    manifest.proof = {build,registry:registry.target,reference,record:1,intervalKey:key,expires,
        verifierHash:ethers.keccak256(await ethers.provider.getCode(verifier.target))}
    return {...pool,registry,comparison}
}
module.exports = {setup,eligible,intervalKey}
if(require.main===module) setup().then(({manifest,comparison})=>{
    fs.writeFileSync(path.join(root,'ai-engine/deployment.json'),JSON.stringify(manifest,null,2))
    console.log(JSON.stringify({comparison,registry:manifest.proof.registry,reference:manifest.proof.reference}))
}).catch(error=>{console.error(error);process.exitCode=1})
