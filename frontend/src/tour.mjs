import record from './tour.json' with { type:'json' }

export const chapters = [0,12,25,38,52,66,78,90]
export function validate(r) {
    const {frames,events,sale,rejected,run} = r
    const exact = (obj,keys) => Object.keys(obj).sort().join() === keys.split(' ').sort().join()
    if (!exact(r,'version frames events sale rejected readings run seed') || r.version !== 1 ||
        !/^[a-f0-9-]{36}$/.test(run) || r.seed!==parseInt(run.slice(0,8),16)%2**31 ||
        !exact(sale,'step wh fee credit deliveryId') || !sale.deliveryId.startsWith('dlv-'+run.slice(0,8)+'-') ||
        sale.wh!==100 || !Number.isSafeInteger(sale.credit) || sale.credit<=0 || sale.fee!==1 ||
        !exact(rejected,'commandId step') || !/^[a-f0-9-]{36}$/.test(rejected.commandId) ||
        JSON.stringify(r.readings)!=='[28,4]') throw Error('Invalid incident evidence')
    if (!frames.length || frames.some((row,i)=>row.length!==48 || row.some(x=>!Number.isFinite(x)) ||
        row[0]!==frames[0][0]+i || row[1]!==((row[0]-1)%48)+1 || row[2]<10 || row[2]>500 ||
        row.slice(3).some((x,j)=>x<0 || (j%3===2 && x>100)))) throw Error('Invalid telemetry or gap')
    if (events.map(e=>e.action).join()!=='alert,investigate,hold,blocked,denied,follow-up,release,close' ||
        events.some((e,i)=>!exact(e,'step seq role action') || !Number.isInteger(e.step) ||
            !Number.isInteger(e.seq) || !['system','gateway','analyst','operator'].includes(e.role) ||
            e.step>frames.at(-1)[0] || (i && (e.seq<=events[i-1].seq || e.step<events[i-1].step))) ||
        !(frames[0][0]<sale.step && sale.step<events[0].step && rejected.step>=events[2].step-1 &&
            rejected.step<=events[3].step)) throw Error('Invalid decision order')
}
validate(record)
export function project(seconds) {
    const t = Math.max(0,Math.min(90,seconds))
    const {frames,events,sale,rejected,run} = record
    const chapter = Math.min(6,chapters.findLastIndex(at=>at<=t))
    const stops = [frames[0][0],sale.step,events[0].step,events[2].step,events[4].step,events[6].step,events[7].step]
    const cues = [...chapters.slice(0,-1),44,59,90].sort((a,b)=>a-b)
    stops.splice(4,0,events[3].step)
    stops.splice(6,0,events[5].step)
    const cue = Math.min(stops.length-1,cues.findLastIndex(at=>at<=t))
    const start = stops[cue]
    const end = stops[cue+1] ?? start
    const step = Math.floor(start+(end-start)*(t-cues[cue])/(cues[cue+1]-cues[cue]))
    const row = frames[step-frames[0][0]]
    const nodes = Array.from({length:15},(_,nodeId)=>({
        nodeId,generationKW:row[3+3*nodeId],loadKW:row[4+3*nodeId],socPct:row[5+3*nodeId]
    }))
    return {run,chapter,step,interval:row[1],fee:row[2],nodes,held:t>=38&&t<66,
        fill:t>=12?sale:null, flow:t>=12&&t<25, blocked:t>=44?rejected.commandId:null,
        decision:cue<2?'monitor':events[cue-1].action}
}
