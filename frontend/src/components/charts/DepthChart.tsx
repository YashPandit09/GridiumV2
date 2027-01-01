export type Depth = {reference:number,feeBps:number,rows:{side:string,amountIn:string,amountOut:string,
    price:number,priceImpactBps:number,feeAmount:string}[]}

export default function DepthChart({depth}:{depth:Depth}) {
    return <section className="rounded-xl border border-slate-700 bg-slate-900 p-5">
        <h3 className="text-sm font-semibold">Simulated AMM depth</h3>
        <p className="text-xs my-2 text-slate-400">Indicative spot {depth.reference.toFixed(6)} · {depth.feeBps} bps fee</p>
        <table className="w-full text-xs text-right tabular-nums">
            <thead className="text-slate-400"><tr><th className="text-left">Pay</th><th>Receive</th><th>Price / kWh</th><th>Impact</th></tr></thead>
            <tbody>{depth.rows.map(row=>{
                const sell = row.side==='energy_to_stable'
                return <tr className="border-t border-slate-800" key={row.side+row.amountIn}>
                    <td className={'text-left py-1.5 '+(sell?'text-amber-300':'text-emerald-300')}>
                        {Number(row.amountIn)/(sell?1000:1e6)} {sell?'kWh':'USDC'}</td>
                    <td>{Number(row.amountOut)/(sell?1e6:1000)} {sell?'USDC':'kWh'}</td>
                    <td>{row.price.toFixed(6)}</td><td>{(row.priceImpactBps/100).toFixed(2)}%</td>
                </tr>
            })}</tbody>
        </table>
    </section>
}
