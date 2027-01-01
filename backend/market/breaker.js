const {risk}=require('./risk')
const {surveillance}=require('../security/surveillance')

function mount(app,guard,engine,store,journal,healthy,actorOf,protectedMode) {
    app.get('/market/risk',guard('market:read'),async(req,res)=>{
        try {
            const {data:s}=await engine.get('/internal/risk',{timeout:2500})
            const devices=store? (await store.pool.query('SELECT device_id,node_id,status FROM devices')).rows:[]
            const pending=store? (await store.pool.query(`SELECT command_id FROM trade_intents WHERE receipt IS NULL
                UNION SELECT command_id FROM orders WHERE status IN ('hold','accepted','unknown')`)).rows:[]
            const outstanding=[...new Set([...s.pending,...pending.map(p=>p.command_id)])]
            const fresh=healthy() && s.fresh
            const metrics=risk({...s,paused:s.paused||!fresh})
            res.set('Cache-Control','no-store').json({metrics,fresh,outstanding,policy:s.policy,
                rejected:s.rejected,alerts:surveillance(s,devices,s.liquidity||[]),unmet:s.unmetKwh,
                served:s.servedKwh})
        } catch {res.sendStatus(503)}
    })
    for(const action of ['restrict','pause','recover','resume']){
        const reopening=['recover','resume'].includes(action)
        app.post('/market/'+action,guard(reopening?'market:resume':'market:pause'),async(req,res)=>{
            if(!protectedMode || !store || !journal) return res.sendStatus(503)
            const {runId,reason,version,nodeId}=req.body||{}
            if(typeof runId!=='string'||!Number.isSafeInteger(version)||typeof reason!=='string'||
                reason.trim().length<3||reason.length>200) return res.sendStatus(400)
            try {
                if(reopening){
                    if(!healthy()) return res.sendStatus(503)
                    await journal.sync(runId)
                    if(!healthy()) return res.sendStatus(503)
                }
                const {data}=await engine.post('/internal/market/'+action,{runId,reason,version,nodeId},
                    {headers:{'X-Gridium-Actor':actorOf(req.session)},timeout:1500})
                await journal.sync(data.runId)
                res.json(data)
            } catch(error){res.sendStatus(error.response?.status===409?409:503)}
        })
    }
}
module.exports={mount}
