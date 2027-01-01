self.onmessage = async ({data}) => {
    try {
        async function artifact(name) {
            const response = await fetch('/proof/'+name,{cache:'no-store'})
            if (!response.ok) throw Error()
            const bytes = await response.arrayBuffer()
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
            const hex = Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')
            if (hex!==data.hashes[name]) throw Error()
            return new Uint8Array(bytes)
        }
        const [script,wasm,key,vk] = await Promise.all(['snarkjs.min.js','energy.wasm','energy.zkey','key.json'].map(artifact))
        importScripts(URL.createObjectURL(new Blob([script],{type:'text/javascript'})))
        const {proof,publicSignals} = await self.snarkjs.groth16.fullProve(data.input,wasm,key,undefined,undefined,{singleThread:true})
        if (!await self.snarkjs.groth16.verify(JSON.parse(new TextDecoder().decode(vk)),publicSignals,proof)) throw Error()
        const args = await self.snarkjs.groth16.exportSolidityCallData(proof,publicSignals)
        self.postMessage(JSON.parse('['+args+']'))
    } catch { self.postMessage(null) }
}
