const {normalize,candles,portfolio,SLOT,START,HALF_HOUR} = require('./portfolio')
const {depth} = require('./depth')
const example = require('../../fixtures/market-session.json')

function summary(runId,fills,clock,privateView=false) {
    const last = fills.at(-1)
    return {runId,clock,slot:SLOT,candles:candles(fills,clock),
        last:last && {price:last.price,time:last.time},fills:privateView?[]:fills}
}
function project(snapshot,nodeId,privateView) {
    const {runId,accounts,postings=[]}=snapshot
    const clock = Date.parse(snapshot.clock)
    const fills = normalize(snapshot.fills,runId)
    const normalizedPostings=postings.map(p=>({...p,time:p.time??START+((p.step??1)-1)*HALF_HOUR}))
    if (!Number.isFinite(clock) || fills.at(-1)?.time>clock || normalizedPostings.some(p=>p.time>clock))
        throw Error('Invalid market clock')
    const result = summary(runId,fills,clock,privateView)
    result.step = snapshot.step ?? Math.max(1,result.candles.length)
    result.depth = snapshot.paused ? null : depth(snapshot)
    if (nodeId!==undefined) {
        const opening={energyWh:100000,stableMinor:100000000}
        const account=portfolio({nodeId,runId,clock,fills,opening,postings:normalizedPostings})
        const expected=accounts[nodeId]
        if (account.energyWh!==expected.energyWh || account.stableMinor!==expected.stableMinor ||
            (expected.collateralMinor!==undefined && account.collateralMinor!==expected.collateralMinor) ||
            (expected.shares!==undefined && account.shares!==expected.shares))
            throw Error('Household ledger mismatch')
        result.account=account
        result.fills=account.fills
    }
    return result
}
function worked() {
    const {runId,accounting}=example
    return {...summary(runId,normalize(example.fills,runId),START),basisExample:accounting,
        account:portfolio({...accounting,nodeId:0,runId,clock:START+1,fills:normalize(accounting.fills,runId)})}
}
function mount(app,guard,engine,store,healthy) {
    const live = async (req,res)=>{
        const nodeId = req.params.node===undefined ? undefined : Number(req.params.node)
        if (nodeId!==undefined && (!Number.isInteger(nodeId)||nodeId<0||nodeId>15)) return res.sendStatus(400)
        try {
            if (!healthy()) return res.sendStatus(503)
            const {data} = await engine.get('/internal/terminal',{timeout:3500})
            res.set('Cache-Control','no-store').json(project(data,nodeId,Boolean(req.session)))
        } catch {res.status(503).json({error:'Ledger unavailable or unreconciled'})}
    }
    app.get('/terminal',guard('market:read'),live)
    app.get('/terminal/node/:node',guard('node:read:own',req=>({nodeId:Number(req.params.node)})),
        (req,res,next)=>req.session && req.session.nodeId!==Number(req.params.node)?res.sendStatus(403):next(),live)
    app.get('/terminal/worked',guard('market:read'),(_req,res)=>res.json(worked()))
    app.post('/terminal/posting',guard('trade:execute',req=>({nodeId:req.body?.nodeId})),async(req,res)=>{
        const nodeId=req.body?.nodeId
        if (!Number.isInteger(nodeId)||nodeId<0||nodeId>15 || (req.session && req.session.nodeId!==nodeId))
            return res.sendStatus(403)
        try {
            if (!healthy()) return res.sendStatus(503)
            const headers={}
            if (req.session) {
                headers['X-Gridium-Actor']=req.session.role+':'+req.session.userId
                headers['X-Gridium-Node']=String(nodeId)
            }
            const {data}=await engine.post('/posting',req.body,{timeout:3500,headers})
            res.status(201).json(data)
        } catch (error) {
            if (error.response) return res.status(error.response.status).json(error.response.data)
            res.status(503).json({error:'Ledger unavailable'})
        }
    })
    app.get('/terminal/replay/:run/:step',guard('history:read'),async(req,res)=>{
        try {
            const {run}=req.params
            const step=Number(req.params.step)
            if (!store || !Number.isSafeInteger(step) || step<1) return res.sendStatus(400)
            const {rows} = await store.pool.query(`
                SELECT e.sequence::bigint AS sequence,o.step,o.side,o.status,o.node_id AS "nodeId",
                    o.run_id AS "runId",o.command_id AS "commandId",f.delivery_id AS "deliveryId",
                    f.amount_in::float8 AS "amountIn", f.amount_out::float8 AS "amountOut",
                    f.fee_amount::float8 AS "feeAmount",o.fee_bps AS "feeBps"
                FROM events e JOIN fills f ON f.run_id=e.run_id AND f.command_id=e.payload->>'commandId'
                JOIN orders o ON o.run_id=f.run_id AND o.command_id=f.command_id
                WHERE e.run_id=$1 AND e.type='SWAP' AND e.outcome='filled' AND o.step<=$2
                ORDER BY e.sequence`,[run,step])
            const {rows:postingRows} = await store.pool.query(`
                SELECT sequence::bigint AS sequence,step,payload
                FROM events WHERE run_id=$1 AND type='POSTING' AND step<=$2
                ORDER BY sequence`,[run,step])
            const postings=postingRows.map(r=>({...r.payload,runId:run,step:r.step,sequence:Number(r.sequence),
                time:r.payload.time??START+(r.step-1)*HALF_HOUR}))
            const result=summary(run,normalize(rows.map(r=>({...r,sequence:Number(r.sequence)})),run),START+(step-1)*HALF_HOUR,Boolean(req.session))
            if(!req.session) result.postings=postings
            res.json(result)
        } catch {res.sendStatus(503)}
    })
}
module.exports={mount,project,worked}
