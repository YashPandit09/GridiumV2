const {expect} = require('chai')
const {ethers} = require('hardhat')
const {deploy} = require('../scripts/deploy')

function expectedSwapOut(resIn, resOut, amountIn, feeBps) {
    const fee = (amountIn * feeBps) / 10000n
    const netIn = amountIn - fee
    return resOut - (resOut - (resOut * netIn) / (resIn + netIn))
}

describe('pool accounting over deterministic sequences',()=>{
    it('reconciles each reserve, share total, formula and collateral across mixed operations',async()=>{
        const {amm,token,lp,trader,oracle}=await deploy()
        await expect(amm.connect(trader).removeLiquidity(1)).to.be.reverted
        await expect(amm.connect(trader).addLiquidity(0,1)).to.be.reverted
        await expect(amm.connect(trader).removeLiquidity(0)).to.be.reverted
        await expect(amm.connect(lp).removeLiquidity((await amm.lpShares(lp.address))+1n)).to.be.reverted
        // Imbalanced deposit mints the lesser proportional share count.
        const totalBefore=await amm.totalLPShares()
        await amm.connect(trader).addLiquidity(500000,45000000)
        expect(await amm.lpShares(trader.address)).to.equal((500000n*totalBefore)/5000000n)
        const fees=[10n,134n,500n]
        let seed=407
        let lockedTotal=0n
        let hasCommitment=false
        for(let i=0;i<36;i++){
            seed=(seed*48271)%2147483647
            const amount=BigInt(1000+seed%5000)
            const feeBps=fees[i%fees.length]
            await amm.connect(oracle).updateSwapFee(feeBps)
            const k=await amm.k()
            const eRes=await amm.energyReserve()
            const sRes=await amm.stableReserve()
            if(i%9===3 && !hasCommitment){
                const escrow=BigInt(1+seed%105)
                await token.connect(trader).lockCollateral(escrow)
                await amm.connect(trader).commitEnergyDelivery(100)
                lockedTotal+=escrow
                hasCommitment=true
            } else if(i%9===6 && hasCommitment){
                if(i%2===0){
                    await amm.connect(oracle).completeDelivery(trader.address)
                } else {
                    await token.connect(oracle).flagDeliveryFailure(trader.address)
                    await amm.connect(oracle).slashBadActor(trader.address)
                }
                lockedTotal=0n
                hasCommitment=false
            } else if(seed%3===0){
                await amm.connect(trader).removeLiquidity(1)
            } else if(seed%3===1){
                const expectedOut=expectedSwapOut(eRes,sRes,amount,feeBps)
                const [quotedOut]=await amm.quoteEnergyForStable(amount)
                expect(quotedOut).to.equal(expectedOut)
                await amm.connect(trader).swapEnergyForStable(amount,expectedOut)
                expect(await amm.energyReserve()).to.equal(eRes+amount)
                expect(await amm.stableReserve()).to.equal(sRes-expectedOut)
                expect(await amm.k()).to.be.at.least(k)
            } else {
                const expectedOut=expectedSwapOut(sRes,eRes,amount,feeBps)
                const [quotedOut]=await amm.quoteStableForEnergy(amount)
                expect(quotedOut).to.equal(expectedOut)
                await amm.connect(trader).swapStableForEnergy(amount,expectedOut)
                expect(await amm.stableReserve()).to.equal(sRes+amount)
                expect(await amm.energyReserve()).to.equal(eRes-expectedOut)
                expect(await amm.k()).to.be.at.least(k)
            }
            expect(await token.balanceOf(amm.target,1)).to.equal(await amm.energyReserve())
            expect(await token.balanceOf(amm.target,0)).to.equal(await amm.stableReserve())
            expect(await token.balanceOf(token.target,0)).to.equal(lockedTotal)
            expect(await amm.totalLPShares()).to.equal(await amm.lpShares(lp.address)+await amm.lpShares(trader.address))
        }
        if(hasCommitment){
            await amm.connect(oracle).completeDelivery(trader.address)
            lockedTotal=0n
        }
        expect(await token.balanceOf(token.target,0)).to.equal(lockedTotal)
        for(const wallet of [trader,lp]) await amm.connect(wallet).removeLiquidity(await amm.lpShares(wallet.address))
        expect(await amm.k()).to.equal(0)
        expect(await token.balanceOf(amm.target,1)).to.equal(0)
        expect(await token.balanceOf(amm.target,0)).to.equal(0)
        // Re-seeding after full drain works cleanly.
        await amm.connect(lp).addLiquidity(1000,1000)
        expect(await amm.totalLPShares()).to.equal(1000)
    })

    it('enforces boundary values for dust, zero-floor fees, reserves, and extreme inputs',async()=>{
        const {amm,oracle,trader}=await deploy()
        await amm.connect(oracle).updateSwapFee(10)
        // 100 micro-USDC at 10 bps floors fee to 0, output matches constant-product formula.
        const [out,fee]=await amm.quoteStableForEnergy(100)
        expect(fee).to.equal(0n)
        expect(out).to.equal(expectedSwapOut(421000000n,5000000n,100n,10n))
        await expect(amm.connect(trader).swapStableForEnergy(1,0)).to.be.revertedWith('AegisAMM: zero output')
        await expect(amm.connect(trader).swapEnergyForStable(ethers.MaxUint256,0)).to.be.reverted
        await expect(amm.connect(oracle).updateSwapFee(9)).to.be.reverted
        await expect(amm.connect(oracle).updateSwapFee(501)).to.be.reverted
        await expect(amm.connect(trader).addLiquidity(1,0)).to.be.revertedWith('AegisAMM: zero liquidity')
    })
})
