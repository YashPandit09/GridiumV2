const {normalize}=require('../market/portfolio')

function surveillance(snapshot,devices=[],liquidity=[]){
    const {runId,step,physical,deliveries}=snapshot
    const fills=normalize(snapshot.fills,runId).filter(f=>f.step===step)
    const alerts=[], groups=new Map()
    const evidence=f=>({order:f.commandId,nodeId:f.nodeId,delivery:f.deliveryId,wh:f.energyWh,
        owner:deliveries.find(d=>d.deliveryId===f.deliveryId)?.nodeId??null,
        devices:devices.filter(d=>d.node_id===f.nodeId).map(d=>[d.device_id,d.status]),
        conditions:physical.find(n=>n.nodeId===f.nodeId)??null})
    function flag(rule,observed,explanation,rows){
        alerts.push({rule,observed,explanation,evidence:rows.map(evidence)})
    }
    for(const [i,f] of fills.entries()){
        if(!groups.has(f.nodeId)) groups.set(f.nodeId,[])
        groups.get(f.nodeId).push(f)
        const d=deliveries.find(d=>d.deliveryId===f.deliveryId)
        if(!d || d.nodeId!==f.nodeId || d.commandId!==f.commandId || d.energyWh!==f.energyWh)
            flag('Ownership or delivery mismatch',f.deliveryId,'Delayed delivery indexing or a device reassignment may explain this.',[f])
        if(i && Math.abs(f.price/fills[i-1].price-1)>=0.05)
            flag('Price jump',f.price+' USDC/kWh','A large scheduled purchase can move the pool.',[fills[i-1],f])
    }
    for(const rows of groups.values()){
        const wh=rows.reduce((sum,f)=>sum+f.energyWh,0)
        if(wh>=20000 || rows.length>=5)
            flag('Volume or frequency',wh+' Wh across '+rows.length+' fills','Check for a planned battery discharge or demand response.',rows)
    }
    if(groups.size>=3) flag('Cluster',groups.size+' participants','Check scheduled dispatch and known peak demand.',fills)
    for(const event of liquidity){
        if(event.runId===runId && event.step===step && event.before>0 && Math.abs(event.after-event.before)*10>=event.before)
            flag('Liquidity change',event.id+' · '+event.before+' → '+event.after+' shares',
                event.planned?'Planned liquidity exit on record.':'Check the liquidity provider withdrawal schedule.',[])
    }
    return alerts
}
module.exports={surveillance}
