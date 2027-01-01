import {useGridiumAMM} from '../hooks/useGridiumAMM'
export default function ChainExplorer({token}:{token?:string}) {
    const {state,message,refresh} = useGridiumAMM(token)
    return <section className="p-4 space-y-3 bg-slate-900 rounded-lg">
        <h2 className="font-semibold">Local chain settlement</h2>
        <button className="text-sky-300 underline" onClick={refresh}>Read confirmed receipts</button>
        <p role="status">{message}</p>
        {state && <><p>Chain {state.chainId} · Block {Number(state.height)} · Fee {state.feeBps} bps</p>
            <p>{state.energyWh} Wh · {state.stableMinor} micro-USDC</p>
            <details><summary>Contract tests · {state.revision.slice(0,12)}</summary>
                {state.test ? <div className="break-all">
                    <p>Compiler {state.test.compiler}</p>
                    <p>Test swap {state.test.swap}</p>
                    <p>Stable reserve after test swap {state.test.afterSwap} · after penalty {state.test.afterPenalty} micro-USDC</p>
                </div> : <p>Matching test report unavailable</p>}
            </details>
            <details><summary>Deployment accounts</summary>{Object.entries(state.roles).map(([role,address])=><p key={role}>{role} · {address}</p>)}</details>
            <ol className="max-h-64 overflow-auto text-xs break-all">{Object.entries(state.events).reverse().map(([id,e])=>
                <li key={id} className="py-1">{e.type} · {e.transactionHash} · log {e.index}
                    {e.type==='LiquidityReview' && <p className="text-amber-200">LP supply moved by at least 10%. Check for a planned liquidity exit or scheduled deposit.</p>}
                    {e.receipt && <details><summary className="cursor-pointer text-sky-300">Open confirmed receipt</summary>
                        <pre className="whitespace-pre-wrap">{JSON.stringify(e.receipt,null,2)}</pre>
                    </details>}
                </li>)}</ol></>}
        <p className="text-xs">Check surplus proof availability in the ZK Terminal.</p>
    </section>
}
