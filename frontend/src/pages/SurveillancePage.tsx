type Evidence={order:string,nodeId:number,delivery:string,wh:number,owner:number|null,devices:string[][],
    conditions:{loadKW:number,generationKW:number,socPct:number}|null}
export type Alert={rule:string,observed:string,explanation:string,evidence:Evidence[]}

export default function SurveillancePage({alerts}:{alerts:Alert[]}) {
    return <section className="space-y-3 border-t border-slate-700 pt-4">
        <h3 className="text-lg font-semibold">Surveillance · current half-hour</h3>
        <p className="text-sm text-slate-400">Review prompts only. Correlation cannot establish intent. Device status is current at review.</p>
        {!alerts.length && <p>No matching activity this interval</p>}
        {alerts.map((a,i)=><details key={a.rule+i} className="rounded-xl bg-slate-950 p-4">
            <summary className="cursor-pointer text-amber-200">{a.rule} · {a.observed}</summary>
            <p className="my-2">{a.explanation}</p>
            {a.evidence.map(e=><div key={e.delivery} className="border-t border-slate-800 py-2 text-sm break-all">
                <p>Node {e.nodeId} · {e.wh} Wh · Order {e.order} · Delivery {e.delivery} · Owner {e.owner??'unknown'}</p>
                <p className="text-slate-400">{e.devices.map(d=>d.join(' ')).join(', ')||'Device unknown'} · {e.conditions?
                    e.conditions.loadKW+' kW load · '+e.conditions.generationKW+' kW generation · '+e.conditions.socPct+'% charge':'Physical readings unavailable'}</p>
            </div>)}
        </details>)}
    </section>
}
