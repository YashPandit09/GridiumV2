const {expect} = require('chai')
const {deploy} = require('../scripts/deploy')
describe('pool accounting over deterministic sequences',()=>{
    it('reconciles each reserve and share total across two providers',async()=>{
        const {amm,token,lp,trader}=await deploy()
        await expect(amm.connect(trader).removeLiquidity(1)).to.be.reverted
        await expect(amm.connect(trader).addLiquidity(0,1)).to.be.reverted
        await amm.connect(trader).addLiquidity(500000,42100000)
        let seed=407
        for(let i=0;i<36;i++){
            seed=(seed*48271)%2147483647
            const amount=1000+seed%5000
            const k=await amm.k()
            if(seed%3===0) await amm.connect(trader).removeLiquidity(1)
            else {
                if(seed%3===1) await amm.connect(trader).swapEnergyForStable(amount,1)
                else await amm.connect(trader).swapStableForEnergy(amount,1)
                expect(await amm.k()).to.be.at.least(k)
            }
            expect(await token.balanceOf(amm.target,1)).to.equal(await amm.energyReserve())
            expect(await token.balanceOf(amm.target,0)).to.equal(await amm.stableReserve())
            expect(await amm.totalLPShares()).to.equal(await amm.lpShares(lp.address)+await amm.lpShares(trader.address))
        }
        for(const wallet of [trader,lp]) await amm.connect(wallet).removeLiquidity(await amm.lpShares(wallet.address))
        expect(await amm.k()).to.equal(0)
        expect(await token.balanceOf(amm.target,1)).to.equal(0)
        expect(await token.balanceOf(amm.target,0)).to.equal(0)
    })
})
