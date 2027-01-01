const fs = require("node:fs")
const path = require("node:path")
const {ethers} = require("hardhat")
const {update} = require("./fee")
async function settle() {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname,"../../ai-engine/deployment.json")))
    // Exercise a confirmed update and restore the fixture fee before quoting.
    const fees = []
    for (const bps of [135,134]) fees.push(await update(manifest,ethers.provider,bps))
    const trader = await ethers.getSigner(manifest.wallets.trader)
    const amm = new ethers.Contract(manifest.contracts.AegisAMM,manifest.abi.AegisAMM,trader)
    if (await amm.energyReserve()!==5000000n || await amm.stableReserve()!==421000000n)
        throw Error("Expected fresh seeded pool")
    const [out] = await amm.quoteStableForEnergy(10000000)
    if(out!==114490n) throw Error("Quote mismatch")
    const receipt = await (await amm.swapStableForEnergy(10000000,out)).wait()
    if(receipt.status!==1) throw Error("Swap unconfirmed")
    console.log(JSON.stringify({fees,transactionHash:receipt.hash,energyWh:String(await amm.energyReserve()),stableMinor:String(await amm.stableReserve())}))
}
settle().catch(e=>{console.error(e.message);process.exitCode=1})
