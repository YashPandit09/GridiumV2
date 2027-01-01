/** Offline replay policy. One fixture command is associated with each disputed interval. */
function disposition(reasons, enforced) {
    const admission = ['unique','enrolled','authorized','freshness','verified','available']
    if (admission.some(reason => reasons.includes(reason))) return 'denied'
    if (reasons.includes('delivered')) return 'pending reconciliation'
    if (enforced && reasons.some(reason => ['capacity','consistent','charge'].includes(reason))) return 'held'
    return 'eligible'
}
function recoveryDecision(held, fresh, reconciled, actor) {
    return held && fresh && reconciled && actor === 'operator' ? 'released' : 'review required'
}
module.exports = { disposition, recoveryDecision }
if (require.main === module) {
    const rows = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
    process.stdout.write(JSON.stringify(rows.map((reasons,index) => {
        const state = disposition(reasons,true)
        const next = rows[index+1]
        const recovery = state === 'held' ? recoveryDecision(true,next?.length===0,
            Boolean(next) && !next.includes('consistent') && !next.includes('delivered'),'operator') : null
        return [disposition(reasons,false),state,recovery]
    })))
}
