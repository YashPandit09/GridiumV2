import {useState, type FormEvent} from 'react'
import {Contract, JsonRpcProvider, keccak256, type InterfaceAbi, type Log} from 'ethers'
import {useGridStore} from '../store/useGridStore'

const base = import.meta.env.VITE_GATEWAY_URL || (import.meta.env.DEV ? 'http://127.0.0.1:8000' : location.origin)
const button = 'rounded-lg bg-sky-300 px-4 py-2 text-slate-950 font-semibold disabled:opacity-50'
type Deployment = {block:number,blockHash:string,verifier:string,contracts:{AegisAMM:string},wallets:{trader:string},
    abi:{AegisAMM:InterfaceAbi},proof:{record:number,verifierHash:string,build:{hashes:Record<string,string>},
        registry:string,reference:{transactionHash:string,digest:string,custodian:string,timestamp:string}}}

async function deployment(token?:string):Promise<Deployment> {
    const response = await fetch(base+'/chain/proof',{headers:token?{Authorization:'Bearer '+token}:{}})
    if (!response.ok) throw Error()
    return response.json()
}

function canonical(value:unknown):string {
    if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']'
    if (value && typeof value==='object') {
        const obj = value as Record<string,unknown>
        return '{'+Object.keys(obj).sort().map(k=>JSON.stringify(k)+':'+canonical(obj[k])).join(',')+'}'
    }
    return JSON.stringify(value)
}

export function EvidenceCheck({token}:{token?:string}) {
    const [result,setResult] = useState('')
    async function verify(file:File) {
        setResult('Checking local registry…')
        const rpc = new JsonRpcProvider('http://127.0.0.1:8545')
        try {
            const {proof,block,blockHash} = await deployment(token)
            const ref = proof.reference
            if ((await rpc.getNetwork()).chainId!==31337n || (await rpc.getBlock(block))?.hash!==blockHash) throw Error()
            const registry = new Contract(proof.registry,['function anchoredAt(bytes32) view returns(uint256)',
                'function custodian() view returns(address)','event Anchored(bytes32 indexed digest,address indexed actor,uint256 timestamp)'],rpc)
            const tx = await rpc.getTransactionReceipt(ref.transactionHash)
            if (tx?.status!==1 || tx.to!==proof.registry || tx.from!==ref.custodian ||
                await registry.custodian()!==ref.custodian || String(await registry.anchoredAt(ref.digest))!==ref.timestamp ||
                !tx.logs.some(log=>log.address===proof.registry && registry.interface.parseLog(log)?.args.digest===ref.digest)) throw Error()
            const copy = JSON.parse(await file.text())
            const bytes = new TextEncoder().encode(canonical({version:1,scope:'gridium-case-export',records:[copy]}))
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
            const hex = '0x'+Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')
            setResult(hex===ref.digest?'Case export matches the anchor':'Case export inconsistent')
        } catch { setResult('Evidence check unavailable') }
        finally {rpc.destroy()}
    }
    return <section className="p-5 rounded-xl bg-slate-900 space-y-3">
        <h2 className="text-xl font-semibold">Audit the anchored lab case</h2>
        <label>Redacted case JSON <input type="file" accept=".json" onChange={e=>{
            const file=e.target.files?.[0]
            if (file) void verify(file)
        }}/></label>
        <p role="status">{result}</p>
    </section>
}

export default function ZkTerminalPage() {
    const events = useGridStore(s => s.events)
    const penalties = events.filter(e => e.type === 'SLASH')
    const [result,setResult] = useState('')
    const [busy,setBusy] = useState(false)
    async function submit(event:FormEvent<HTMLFormElement>) {
        event.preventDefault()
        const values=new FormData(event.currentTarget)
        const solar=Number(values.get('solar')), load=Number(values.get('load'))
        if (solar<=load) return setResult('A positive surplus is required.')
        setBusy(true)
        setResult('Checking deployment and proving in this browser…')
        const rpc = new JsonRpcProvider('http://127.0.0.1:8545')
        let worker:Worker|undefined
        let submitted=false
        try {
            const m=await deployment()
            if ((await rpc.getNetwork()).chainId!==31337n || (await rpc.getBlock(m.block))?.hash!==m.blockHash ||
                keccak256(await rpc.getCode(m.verifier))!==m.proof.verifierHash) throw Error()
            const signer=await rpc.getSigner(m.wallets.trader)
            const amm=new Contract(m.contracts.AegisAMM,m.abi.AegisAMM,signer)
            if (await amm.zkVerifier()!==m.verifier) throw Error()
            const allocation=m.proof.record
            const record=await amm.allocations(allocation)
            if (record.used || record.owner!==m.wallets.trader || Number(record.amountWh)!==solar-load)
                return setResult('Allocation already used or ineligible.')
            const [a,b,c,signals]=await new Promise<[string[],string[][],string[],string[]]>((resolve,reject)=>{
                worker=new Worker('/surplus-worker.js')
                const timer=setTimeout(reject,45000)
                worker.onerror=()=>{clearTimeout(timer);reject()}
                worker.onmessage=e=>{clearTimeout(timer);if(e.data) resolve(e.data);else reject()}
                worker.postMessage({hashes:m.proof.build.hashes,input:{total_solar:solar,total_load:load,allocation}})
            })
            if (Number(signals[0])!==solar-load || Number(signals[1])!==allocation) throw Error()
            const tx=await amm.addLiquidityWithProof(allocation,solar-load,421,a,b,c)
            submitted=true
            const receipt=await tx.wait()
            const eventLog=receipt.logs.find((log:Log)=>log.address===m.contracts.AegisAMM &&
                log.topics[0]===amm.interface.getEvent('SurplusDeposited')?.topicHash)
            const booked=eventLog && amm.interface.parseLog(eventLog)?.args
            if (receipt.status!==1 || !booked || booked.owner!==m.wallets.trader ||
                Number(booked.record)!==allocation || Number(booked.amountWh)!==solar-load ||
                booked.shares<=0n || !(await amm.allocations(allocation)).used) throw Error()
            setResult('Verified local deposit · '+receipt.hash)
        } catch {setResult(submitted?'Receipt unconfirmed. Check the original transaction.':'Proof unavailable or rejected.')}
        finally {worker?.terminate();rpc.destroy();setBusy(false)}
    }
    return <div className="space-y-6 p-6 text-slate-100">
        <h1 className="text-3xl font-bold">Surplus proof · local lab</h1>
        <form onSubmit={submit} className="space-y-4 rounded-xl bg-slate-900 p-5">
            <p>Allocation 1 · one simulated interval · 5 Wh and 421 micro-USDC from the Hardhat trader</p>
            <p>Prove integer subtraction locally. Meter authenticity requires separate checks.</p>
            {['solar','load'].map(name=><label key={name} className="block">{name} Wh
                <input className="ml-3 rounded bg-slate-800 p-2" name={name} required type="number" min="0" max="65535" step="1" /></label>)}
            <button disabled={busy} className={button}>Prove and deposit locally</button>
            <p className="break-all" role="status">{result}</p>
        </form>
        <EvidenceCheck/>
        <section data-testid="penalty-events" className="p-5 rounded-xl bg-slate-900 space-y-2">
            <h2 className="text-xl font-semibold">Recent simulated penalty events</h2>
            {penalties.length===0 ? <p className="text-slate-400">No penalty events recorded in this run.</p> :
                <ul className="space-y-1 text-sm font-mono text-amber-300">
                    {penalties.map(e=><li key={e.id}>{e.message}</li>)}
                </ul>}
        </section>
    </div>
}
