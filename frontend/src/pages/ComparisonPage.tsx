import { useState } from 'react'
import summary from '../../../experiments/results/v1/summary.json'
import manifest from '../../../experiments/manifest.json'
import unmet from '../../../experiments/results/v1/plots/unmet.svg'
import imbalance from '../../../experiments/results/v1/plots/imbalance.svg'
import fee from '../../../experiments/results/v1/plots/fee.svg'
import convergence from '../../../experiments/results/v1/plots/convergence.svg'
import reserve from '../../../experiments/results/v1/plots/reserve.svg'
import proof from '../../../experiments/results/v1/plots/proof.svg'

const charts = [unmet, fee, imbalance, reserve, convergence, proof]
const policies = [['fixed_134bps', 'Fixed 134 bps'], ['rule_based', 'Rule'], ['ddpg', 'DDPG']] as const

type Difference = { n: number; mean?: number; ci95?: number[]; inconclusive: boolean }
type Environment = { samples: Record<string, { unmetDifference: Record<string, Difference> }> }

function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ manifest, summary }, null, 1)], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'gridium-phase-14.json'
    link.click()
    URL.revokeObjectURL(url)
}

export default function ComparisonPage() {
    const [index, setIndex] = useState(0)
    const step = summary.replay.steps[index]
    const environments = Object.entries(summary.controllers as unknown as Record<string, Environment>)
    const security = summary.security
    return <section className="space-y-4 border-t border-slate-700 pt-4 text-slate-200">
        <h2 className="text-xl font-semibold">Controlled experiments</h2>
        <p>Recorded synthetic pilot, not a live feed. Training seed 42, evaluation seeds {manifest.seeds[0]} to {manifest.seeds.at(-1)},
            flexible demand 30%, monitored against a fixed 134 bps baseline. Model {manifest.modelVersion}.</p>
        <button className="underline text-sky-300" onClick={download}>Download results and manifest</button>

        <table className="text-sm">
            <caption className="text-left">Unmet kWh per day, candidate minus fixed fee (negative is better)</caption>
            <thead><tr>{['Environment', 'Sample', 'Candidate', 'Days', 'Mean', '95% interval', 'Verdict'].map(name =>
                <th key={name} className="px-2 text-left">{name}</th>)}</tr></thead>
            <tbody>{environments.flatMap(([name, environment]) => Object.entries(environment.samples).flatMap(([sample, data]) =>
                Object.entries(data.unmetDifference).map(([candidate, d]) => <tr key={name + sample + candidate}>
                    <td className="px-2">{name}</td><td className="px-2">{sample}</td><td className="px-2">{candidate}</td>
                    <td className="px-2">{d.n}</td><td className="px-2">{d.mean?.toFixed(4) ?? '—'}</td>
                    <td className="px-2">{d.ci95 ? `${d.ci95[0].toFixed(4)} to ${d.ci95[1].toFixed(4)}` : '—'}</td>
                    <td className="px-2">{d.inconclusive ? 'Inconclusive' : (d.mean ?? 0) < 0 ? 'Lower' : 'Higher'}</td>
                </tr>)))}</tbody>
        </table>

        <p>Security replay: incorrectly settled Wh per disputed case was {security.incorrectWhPerDisputedCase.observation} with
            monitoring only and {security.incorrectWhPerDisputedCase.enforcement} with enforcement. Enforcement also held{' '}
            {security.totals.enforcement.falseHolds} valid trades. Fixtures are deterministic and admission ran offline.</p>

        {charts.map(source => <img key={source} src={source} alt="" className="w-full max-w-3xl" />)}

        <h3 className="font-semibold">Synchronized replay · {summary.replay.scenario}, seed {summary.replay.seed}</h3>
        <label className="block">Half-hour step {step.step}
            <input className="ml-2 w-80" type="range" min={0} max={summary.replay.steps.length - 1} value={index}
                onChange={event => setIndex(Number(event.target.value))} />
        </label>
        <p>Generation {step.generationKW.toFixed(1)} kW · Load {step.loadKW.toFixed(1)} kW</p>
        <ul>{policies.map(([key, label]) => <li key={key}>{label}: {step.policies[key].feeBps} bps,
            unmet {step.policies[key].unmetKwh.toFixed(3)} kWh</li>)}</ul>
    </section>
}
