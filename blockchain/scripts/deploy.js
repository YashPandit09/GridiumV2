const {ethers, artifacts} = require("hardhat")
const fs = require("node:fs")
const path = require("node:path")
async function deploy(verifier=ethers.ZeroAddress) {
    const [admin,oracle,lp,trader] = await ethers.getSigners()
    if ((await ethers.provider.getNetwork()).chainId !== 31337n) throw Error("Expected local chain 31337")
    const token = await ethers.deployContract("EnergyToken",[""])
    await token.waitForDeployment()
    const amm = await ethers.deployContract("AegisAMM",[token.target,134,verifier])
    await amm.waitForDeployment()
    const roles = [
        [token,await token.SETTLEMENT_ROLE(),amm.target],[token,await token.ORACLE_ROLE(),oracle.address],
        [amm,await amm.ORACLE_ROLE(),oracle.address],[amm,await amm.RL_OPERATOR_ROLE(),oracle.address]
    ]
    for (const [contract,role,owner] of roles) await (await contract.grantRole(role,owner)).wait()
    for (const owner of [lp,trader]) {
        await (await token.mintBatch(owner.address,[1,0],[10000000,842000000],"0x")).wait()
        await (await token.connect(owner).setApprovalForAll(amm.target,true)).wait()
    }
    await (await amm.connect(lp).addLiquidity(5000000,421000000)).wait()
    const deployment = await amm.deploymentTransaction().wait()
    const manifest = {version:1,chainId:31337,block:deployment.blockNumber,blockHash:deployment.blockHash,
        contracts:{EnergyToken:token.target,AegisAMM:amm.target},wallets:{admin:admin.address,oracle:oracle.address,lp:lp.address,trader:trader.address},
        abi:{EnergyToken:(await artifacts.readArtifact("EnergyToken")).abi,AegisAMM:(await artifacts.readArtifact("AegisAMM")).abi},
        ids:{energy:1,stable:0},verifier}
    manifest.calls = {energy:amm.interface.encodeFunctionData("energyReserve"),stable:amm.interface.encodeFunctionData("stableReserve"),
        fee:amm.interface.encodeFunctionData("swapFeeBPS"),energyBalance:token.interface.encodeFunctionData("balanceOf",[amm.target,1]),
        stableBalance:token.interface.encodeFunctionData("balanceOf",[amm.target,0])}
    manifest.topics = Object.fromEntries(amm.interface.fragments.filter(f=>f.type==="event").map(f=>[f.topicHash,f.name]))
    manifest.checks = roles.map(([contract,role,owner])=>({
        to:contract.target,data:contract.interface.encodeFunctionData("hasRole",[role,owner]),expected:"1"
    }))
    for (const [method,value] of [["ENERGY_TOKEN_ID",1],["STABLE_TOKEN_ID",0],["zkVerifier",verifier],["token",token.target]]) {
        manifest.checks.push({to:amm.target,data:amm.interface.encodeFunctionData(method),expected:BigInt(value).toString()})
    }
    // Exclude generated EnergyProofVerifier.sol so rebuilding the ceremony artifact
    // does not invalidate revision matching for plain settlement reports.
    const sources = ["contracts/AegisAMM.sol","contracts/EnergyToken.sol",
        "contracts/EvidenceRegistry.sol","contracts/IEnergyProofVerifier.sol","hardhat.config.js","package-lock.json"]
    const hash = require("node:crypto").createHash("sha256")
    for (const source of sources) hash.update(fs.readFileSync(path.join(__dirname,"..",source),"utf8").replaceAll("\r\n","\n"))
    manifest.revision = hash.digest("hex")
    manifest.verifierSourceHash = require("node:crypto").createHash("sha256")
        .update(fs.readFileSync(path.join(__dirname,"..","contracts/EnergyProofVerifier.sol"),"utf8").replaceAll("\r\n","\n"))
        .digest("hex")
    if (await token.balanceOf(amm.target,1)!==5000000n || await token.balanceOf(amm.target,0)!==421000000n)
        throw Error("Seed custody mismatch")
    for (const check of manifest.checks) {
        if (BigInt(await ethers.provider.call({to:check.to,data:check.data})).toString()!==check.expected)
            throw Error("Deployment check failed")
    }
    return {token,amm,admin,oracle,lp,trader,manifest}
}
module.exports = {deploy}
if(require.main === module) deploy().then(({manifest})=>{
    fs.writeFileSync(path.join(__dirname,"../../ai-engine/deployment.json"),JSON.stringify(manifest,null,2))
}).catch(e=>{console.error(e);process.exitCode=1})
