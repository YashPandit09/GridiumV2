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
    let cash=wallets.reduce((n,a)=>n+a.stableMinor+(a.collateralMinor||0),0)
    const mark=closes.get(step)
    const gross=mark ? wallets.reduce((n,a)=>n+Math.abs(a.energyWh)*mark/1000,0) : null
    const postings=(snapshot.postings||[]).filter(p=>p.runId===runId && p.step<=step && p.step>step-48)
    const extByStep=new Map()
    for(const p of postings){
        const entry=extByStep.get(p.step)||{cash:0,energy:0}
        if(p.kind==='deposit') entry.cash+=p.amount
        else if(p.kind==='withdrawal') entry.cash-=p.amount
        else if(p.kind==='transferIn') entry.energy+=p.amount
        else if(p.kind==='transferOut'||p.kind==='expiry'||p.kind==='delivery') entry.energy-=p.amount
        extByStep.set(p.step,entry)
    }
    const snapshots=[], returns=[]
    let index=rows.length-1
    for(let i=step;i>Math.max(0,step-48);i--){
        const price=closes.get(i)
        const ext=extByStep.get(i)||{cash:0,energy:0}
        if(price) snapshots.unshift({equity:cash/1e6+energy*price/1000,price,flow:0})
        // Walking backwards, assign gap movements to the next observable close.
        // No price is inferred for the gap or for an unmarked trailing interval.
        const next=snapshots[0]
        if(next) next.flow+=ext.cash/1e6+ext.energy*next.price/1000
        if(price && closes.has(i-1)) returns.push(Math.log(price/closes.get(i-1)))
        // Unwind external flows and fills to reconstruct prior-step balances.
        cash-=ext.cash
        energy-=ext.energy
        while(index>=0 && rows[index].step===i){
            const f=rows[index--], sign=f.side==='stable_to_energy'?1:-1
            cash+=sign*f.stableMinor
            energy-=sign*f.energyWh
        }
    }
    // Time-weighted wealth index removes external deposit/withdrawal distortion from drawdown.
    let wealth=1, peak=1, drawdown=0
    for(let i=1;i<snapshots.length;i++){
        const prev=snapshots[i-1].equity
        if(prev>0){
            wealth*=(snapshots[i].equity-snapshots[i].flow)/prev
            peak=Math.max(peak,wealth)
            if(peak>0) drawdown=Math.max(drawdown,1-wealth/peak)
        }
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
        drawdown:snapshots.length<2?null:drawdown,gross,participants:volumes.size,
        concentration:volumeWh?Math.max(...volumes.values())/volumeWh:null,
        slippage:slips.length?average(slips):null,matched:slips.length,feeWh,feeMinor,
        sellKwh:band('energy_to_stable',1000),buyStable:band('stable_to_energy',1e6)}
}
module.exports={risk}
