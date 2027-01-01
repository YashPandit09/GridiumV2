const {ethers} = require("ethers")
const fs = require("node:fs")
const path = require("node:path")
async function update(manifest,provider,requested) {
    if (manifest.version!==1 || manifest.chainId!==31337 || (await provider.getNetwork()).chainId!==31337n ||
        (await provider.getBlock(manifest.block))?.hash!==manifest.blockHash) throw Error("Deployment mismatch")
    if (!Number.isInteger(requested) || requested<10 || requested>500) throw Error("Fee outside 10–500 bps")
    const signer = await provider.getSigner(manifest.wallets.oracle)
    const amm = new ethers.Contract(manifest.contracts.AegisAMM,manifest.abi.AegisAMM,signer)
    const before = Number(await amm.swapFeeBPS())
    let receipt
    if (before!==requested) receipt = await (await amm.updateSwapFee(requested)).wait()
    const confirmed = Number(await amm.swapFeeBPS())
    if (confirmed!==requested || (receipt && receipt.status!==1)) throw Error("Fee unconfirmed")
    return {requested,confirmed,transactionHash:receipt?.hash || null}
}
module.exports = {update}
if(require.main===module){
    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname,"../../ai-engine/deployment.json")))
    update(manifest,new ethers.JsonRpcProvider("http://127.0.0.1:8545"),Number(process.argv[2]))
        .then(result=>console.log(JSON.stringify(result))).catch(e=>{console.error(e.message);process.exitCode=1})
}
