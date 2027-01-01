const {expect} = require('chai')
const {ethers,network} = require('hardhat')
const fs = require('node:fs')
const path = require('node:path')
const {setup,eligible,intervalKey} = require('../scripts/proof')
const {groth16} = require('snarkjs')
const dir = path.resolve(__dirname,'../../frontend/public/proof')

describe('Phase 11 surplus and evidence',function(){
    this.timeout(60000)
    it('rejects unavailable artifacts, prior sales, duplicate intervals and a wrong verifier',async()=>{
        expect(()=>eligible({accepted:true,solar:8,load:3,priorSale:1,batteryDelta:0,losses:0})).to.throw()
        const used = new Set()
        const row = {accepted:true,solar:8,load:3,priorSale:0,batteryDelta:0,losses:0,runId:'r',nodeId:0,deviceId:'m',interval:1}
        expect(eligible(row,used)).to.equal(5)
        expect(()=>eligible(row,used)).to.throw('Interval already allocated')
        const token = await ethers.deployContract('EnergyToken',[''])
        await expect(ethers.deployContract('AegisAMM',[token.target,134,token.target])).to.be.revertedWith('Unexpected verifier')
        await expect(groth16.fullProve({},dir+'/absent.wasm',dir+'/energy.zkey')).to.be.rejected
    })
    it('binds allocation, unique interval, owner and amount, then books one deposit',async()=>{
        const {manifest,amm,token,lp,trader,oracle,registry,comparison} = await setup()
        const {proof,publicSignals} = await groth16.fullProve({total_solar:8,total_load:3,allocation:1},
            dir+'/energy.wasm',dir+'/energy.zkey',undefined,undefined,{singleThread:true})
        expect(publicSignals).to.deep.equal(['5','1'])
        const [a,b,c] = JSON.parse('['+await groth16.exportSolidityCallData(proof,publicSignals)+']')
        const deposit = (owner,id,amount)=>amm.connect(owner).addLiquidityWithProof(id,amount,421,a,b,c)
        await expect(deposit(lp,1,5)).to.be.revertedWith('Unavailable allocation')
        const rejected = await ethers.provider.getBlockNumber()
        await expect(amm.connect(trader).addLiquidityWithProof(1,6,421,a,b,c,{gasLimit:1000000}))
            .to.be.revertedWith('Ineligible amount or expiry')
        const failedBlock = await ethers.provider.getBlock(rejected+1)
        const rejectedReceipt = await ethers.provider.getTransactionReceipt(failedBlock.transactions[0])
        expect(rejectedReceipt.status).to.equal(0)
        // One eligible meter interval cannot receive a second allocation ID on-chain.
        await expect(amm.connect(oracle).authorizeSurplus(2,trader.address,5,manifest.proof.expires,manifest.proof.intervalKey))
            .to.be.revertedWith('Interval already allocated')
        await expect(amm.connect(oracle).authorizeSurplus(3,trader.address,5,manifest.proof.expires,ethers.ZeroHash))
            .to.be.revertedWith('Interval already allocated')
        const otherInterval = intervalKey({runId:'fixture',nodeId:0,deviceId:'meter',interval:25})
        await amm.connect(oracle).authorizeSurplus(2,trader.address,5,manifest.proof.expires,otherInterval)
        expect(await amm.intervalAllocations(manifest.proof.intervalKey)).to.equal(1)
        expect(await amm.intervalAllocations(otherInterval)).to.equal(2)
        await expect(deposit(trader,2,5)).to.be.revertedWith('Invalid surplus proof')
        expect(await amm.energyReserve()).to.equal(5000000)
        const receipt = await (await deposit(trader,1,5)).wait()
        await expect(deposit(trader,1,5)).to.be.revertedWith('Unavailable allocation')
        expect(await amm.energyReserve()).to.equal(5000005)
        expect(await amm.stableReserve()).to.equal(421000421)
        expect(await token.balanceOf(amm.target,1)).to.equal(5000005)
        expect(await token.balanceOf(amm.target,0)).to.equal(421000421)
        expect(await amm.lpShares(trader.address)).to.equal(45)
        expect(comparison).to.deep.equal({original:'match',edited:'inconsistent',missing:'unavailable'})
        await expect(registry.anchor(manifest.proof.reference.digest)).to.be.reverted
        await expect(registry.connect(trader).anchor(ethers.id('test'))).to.be.reverted
        await network.provider.send('evm_setNextBlockTimestamp',[manifest.proof.expires])
        await expect(deposit(trader,2,5)).to.be.revertedWith('Ineligible amount or expiry')
        if(process.env.PROOF_REPORT) fs.writeFileSync(process.env.PROOF_REPORT,JSON.stringify({
            publicSignals,verification:manifest.proof,comparison,receipt:receipt.toJSON(),rejectedReceipt:rejectedReceipt.toJSON(),
            rejections:['owner','amount','duplicate interval','zero interval','record substitution','replay','expiry'],lpShares:'45',
            energyWh:'5000005',stableMinor:'421000421'},null,2))
    })
})
