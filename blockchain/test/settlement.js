const {expect} = require('chai')
const {ethers,network} = require('hardhat')
const {deploy} = require('../scripts/deploy')
const {indexChain} = require('../../backend/chain/events')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const quotes = require('../../fixtures/quotes.json')
describe('local settlement',function(){
    let pool
    beforeEach(async()=>{pool=await deploy()})
    it('holds only the reviewed wallet, escalates on a broad decline and requires fresh review',async()=>{
        const {amm,trader,lp}=pool
        const block=()=>ethers.provider.getBlockNumber()
        const zero=ethers.ZeroAddress
        await amm.control(1,trader.address,0,'Review account')
        await expect(amm.connect(trader).swapEnergyForStable(1000,1)).to.be.revertedWith('Account restricted')
        await expect(amm.connect(lp).swapEnergyForStable(350000,1)).to.emit(amm,'MarketDecision')
        expect(await amm.paused()).to.equal(true)
        await expect(amm.control(2,zero,0,'Duplicate')).to.be.reverted
        await expect(amm.connect(lp).removeLiquidity(1)).to.be.revertedWith('Pool paused')
        await expect(amm.control(0,zero,await block(),'Skip review')).to.be.reverted
        await expect(amm.control(3,zero,0,'Stale')).to.be.reverted
        await amm.control(3,zero,await block(),'Review pending')
        await expect(amm.connect(trader).swapStableForEnergy(10000,1)).to.be.revertedWith('Pool paused')
        await expect(amm.control(0,zero,await block(),'')).to.be.reverted
        await amm.control(0,zero,await block(),'Reconciled')
        await expect(amm.connect(lp).removeLiquidity(await amm.totalLPShares()/5n)).to.emit(amm,'LiquidityReview')
    })
    it('handles odd collateral, successful delivery, replay and authority boundaries',async()=>{
        const {amm,token,trader,oracle,lp}=pool
        await expect(amm.connect(lp).control(2,ethers.ZeroAddress,0,'Hold')).to.be.reverted
        await expect(amm.connect(trader).swapEnergyForStable(0,0)).to.be.reverted
        await expect(amm.connect(trader).swapStableForEnergy(1,0)).to.be.reverted
        await expect(amm.connect(trader).swapEnergyForStable(ethers.MaxUint256,0)).to.be.reverted
        await expect(amm.connect(trader).addLiquidityWithProof(1,1,1,[0,0],[[0,0],[0,0]],[0,0])).to.be.reverted
        for (const amount of [1n,101n,200n]) {
            const start = await token.balanceOf(trader.address,0)
            await token.connect(trader).lockCollateral(amount)
            await amm.connect(trader).commitEnergyDelivery(100)
            if(amount===200n) await amm.connect(oracle).completeDelivery(trader.address)
            else {
                await token.connect(oracle).flagDeliveryFailure(trader.address)
                await expect(amm.connect(trader).slashBadActor(trader.address)).to.be.reverted
                await amm.connect(oracle).slashBadActor(trader.address)
            }
            expect(start-await token.balanceOf(trader.address,0)).to.equal(amount===200n?0n:amount/2n)
            expect(await token.balanceOf(amm.target,0)).to.equal(await amm.stableReserve())
            expect(await token.balanceOf(token.target,0)).to.equal(0)
            expect(await token.deliveryFailed(trader.address)).to.equal(false)
            expect(await amm.energyCommitments(trader.address)).to.equal(0)
        }
    })
    it('matches the six Phase 4 integer quotes and bounds fee authority',async()=>{
        const {amm,oracle,trader} = pool
        for (const row of quotes.cases) {
            await amm.connect(oracle).updateSwapFee(row.feeBps)
            const quote = row.side==='stable_to_energy'?amm.quoteStableForEnergy:amm.quoteEnergyForStable
            const [out,fee] = await quote(row.amountIn)
            expect(out).to.equal(row.expected.amountOut)
            expect(fee).to.equal(row.expected.feeAmount)
        }
        for(const fee of [9,501]) await expect(amm.connect(oracle).updateSwapFee(fee)).to.be.reverted
        await expect(amm.connect(trader).updateSwapFee(134)).to.be.reverted
    })
    it('settles actual custody and resumes indexing the receipt',async()=>{
        const {amm,token,trader,oracle,admin,manifest} = pool
        const buy = amm.connect(trader).swapStableForEnergy
        await amm.control(2,ethers.ZeroAddress,0,'Hold')
        await expect(buy(10000000,1)).to.be.reverted
        await amm.control(3,ethers.ZeroAddress,await ethers.provider.getBlockNumber(),'Check custody')
        await amm.control(0,ethers.ZeroAddress,await ethers.provider.getBlockNumber(),'Custody confirmed')
        await token.connect(trader).setApprovalForAll(amm.target,false)
        await expect(buy(10000000,1)).to.be.reverted
        await token.connect(trader).setApprovalForAll(amm.target,true)
        await expect(buy(10000000,114491)).to.be.reverted
        const before = await token.balanceOf(trader.address,1)
        const receipt = await (await buy(10000000,114490)).wait()
        expect(await token.balanceOf(trader.address,1)-before).to.equal(114490)
        expect(await token.balanceOf(trader.address,0)).to.equal(832000000)
        const dir = fs.mkdtempSync(path.join(os.tmpdir(),'grid-chain-'))
        const file = path.join(dir,'checkpoint.json')
        const rpc = (method,params)=>network.provider.send(method,params)
        try {
            const swapped = await indexChain(manifest,rpc,file)
            await expect(indexChain({...manifest,ids:{energy:0,stable:1}},rpc,file)).to.be.rejectedWith('Manifest mismatch')
            expect(swapped.energyWh).to.equal('4885510')
            expect(swapped.stableMinor).to.equal('431000000')
            const initial = await token.balanceOf(trader.address,0)
            await token.connect(trader).lockCollateral(100)
            await amm.connect(trader).commitEnergyDelivery(1)
            await token.connect(oracle).flagDeliveryFailure(trader.address)
            await amm.connect(oracle).slashBadActor(trader.address)
            await expect(amm.connect(oracle).slashBadActor(trader.address)).to.be.reverted
            expect(await token.balanceOf(token.target,0)).to.equal(0)
            expect(initial-await token.balanceOf(trader.address,0)).to.equal(50)
            expect(await token.collateralLocked(trader.address)).to.equal(0)
            expect(await amm.energyCommitments(trader.address)).to.equal(0)
            const resolved = await indexChain(manifest,rpc,file)
            expect(resolved.stableMinor).to.equal('431000050')
            expect(await indexChain(manifest,rpc,file)).to.deep.equal(resolved)
            expect(await amm.zkVerifier()).to.equal(ethers.ZeroAddress)
            expect(await amm.hasRole(await amm.RL_OPERATOR_ROLE(),admin.address)).to.equal(false)
            if(process.env.SETTLEMENT_REPORT) fs.writeFileSync(process.env.SETTLEMENT_REPORT,
                JSON.stringify({revision:process.env.GRIDIUM_REVISION,compiler:require('solc').version(),manifest,
                    receipt:await rpc('eth_getTransactionReceipt',[receipt.hash]),swapped,resolved},null,2))
        } finally {fs.rmSync(dir,{recursive:true,force:true})}
    })
})
