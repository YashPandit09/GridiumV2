const {createHash} = require('node:crypto')

function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
    if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
        .map(key => JSON.stringify(key)+':'+canonical(value[key])).join(',') + '}'
    return JSON.stringify(value)
}

function evidenceManifest(copy) {
    if (copy?.classification !== 'redacted' || !copy.id || !copy.access?.id || !Array.isArray(copy.timeline))
        throw Error('Expected an authorized redacted case export')
    const batch = JSON.parse(JSON.stringify({version:1,scope:'gridium-case-export',records:[copy]}))
    const digest = '0x'+createHash('sha256').update(canonical(batch),'utf8').digest('hex')
    return {version:1,digest}
}
async function compareEvidence(copy,registry,reference) {
    try {
        if (reference?.version!==1 || !registry || !reference.transactionHash) return 'unavailable'
        const receipt = await registry.runner.provider.getTransactionReceipt(reference.transactionHash)
        if (receipt?.status!==1 || receipt.to!==registry.target) return 'unavailable'
        const event = receipt.logs.find(log=>log.address===registry.target &&
            log.topics[0]===registry.interface.getEvent('Anchored').topicHash)
        if (!event) return 'unavailable'
        const {digest,actor,timestamp} = registry.interface.parseLog(event).args
        if (digest!==reference.digest || actor!==reference.custodian || String(timestamp)!==reference.timestamp ||
            await registry.anchoredAt(digest)!==timestamp) return 'inconsistent'
        return evidenceManifest(copy).digest===digest ? 'match' : 'inconsistent'
    } catch {return 'unavailable'}
}
module.exports = {evidenceManifest,compareEvidence}
