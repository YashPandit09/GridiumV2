const {normalize,START,HALF_HOUR} = require('./portfolio')
const {depth} = require('./depth')

function risk(snapshot) {
    const {runId,step,accounts}=snapshot
    const rows=normalize(snapshot.fills,runId).filter(f=>f.step<=step && f.step>step-48)
    const quotes=new Map(snapshot.fills.filter(f=>f.runId===runId && f.quotedOut>0).map(f=>[f.deliveryId,f.quotedOut]))
    const volumes=new Map(), slips=[], closes=new Map()
    let volumeWh=0, feeWh=0, feeMinor=0
    for(const f of rows) {
        closes.set(f.step,f.price)
        volumeWh+=f.energyWh
        volumes.set(f.nodeId,(volumes.get(f.nodeId)||0)+f.energyWh)
        const buy=f.side==='stable_to_energy'
        if(buy) feeMinor+=f.feeAmount
        else feeWh+=f.feeAmount
        const out=quotes.get(f.deliveryId)
        if(out) slips.push(buy ? out/f.energyWh-1 : 1-f.stableMinor/out)
    }
    const wallets=Object.values(accounts)
    let energy=wallets.reduce((n,a)=>n+a.energyWh,0)
    let cash=wallets.reduce((n,a)=>n+a.stableMinor,0)
    const mark=closes.get(step)
    const gross=mark ? wallets.reduce((n,a)=>n+Math.abs(a.energyWh)*mark/1000,0) : null
    const values=[], returns=[]
    let index=rows.length-1
    for(let i=step;i>Math.max(0,step-48);i--){
        const price=closes.get(i)
        if(price) values.unshift(cash/1e6+energy*price/1000)
        if(price && closes.has(i-1)) returns.push(Math.log(price/closes.get(i-1)))
        while(index>=0 && rows[index].step===i){
            const f=rows[index--], sign=f.side==='stable_to_energy'?1:-1
            cash+=sign*f.stableMinor
            energy-=sign*f.energyWh
        }
    }
    let peak=0, drawdown=0
    for(const value of values){
        peak=Math.max(peak,value)
        if(peak) drawdown=Math.max(drawdown,1-value/peak)
    }
    const average=a=>a.reduce((s,v)=>s+v,0)/a.length
    const mean=returns.length?average(returns):0
    const book=snapshot.paused?null:depth(snapshot)
    function band(side,scale){
        if(!book) return null
        const inputs=book.rows.filter(q=>q.side===side && Math.abs(q.price/book.reference-1)<=0.02)
        return Math.max(0,...inputs.map(q=>Number(q.amountIn)/scale))
    }
    return {runId,step,clock:START+(step-1)*HALF_HOUR,intervals:Math.min(step,48),
        gaps:Math.min(step,48)-closes.size,returns:returns.length,fills:rows.length,volumeWh,
        volatility:returns.length<2?null:Math.sqrt(returns.reduce((s,r)=>s+(r-mean)**2,0)/(returns.length-1)),
        drawdown:values.length<2?null:drawdown,gross,participants:volumes.size,
        concentration:volumeWh?Math.max(...volumes.values())/volumeWh:null,
        slippage:slips.length?average(slips):null,matched:slips.length,feeWh,feeMinor,
        sellKwh:band('energy_to_stable',1000),buyStable:band('stable_to_energy',1e6)}
}
module.exports={risk}
