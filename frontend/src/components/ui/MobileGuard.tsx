import { useEffect, useState, type ReactNode } from 'react'

// Read-only highlights from docs/evidence/case.json. Never connect to a live case here.
const highlights = [
    ['Capacity alert', 'The roof meter reported 28 kW. Its rating was 6 kW. An analyst opened a calibration investigation.'],
    ['Settlement hold', 'An operator paused new trades for Household 0. Other households could keep trading.'],
    ['Order rejected', 'Order “blocked” was rejected because of the incident hold. The 100 Wh sale never settled.'],
    ['Release denied', 'The operator needed fresh, signed evidence before lifting the hold. Two release attempts failed.'],
    ['Calibration verified', 'After a fresh 4 kW reading and calibration review, the operator released the hold. The analyst closed the case as a sensor fault. The rejected order stayed rejected.'],
]

export default function MobileGuard({ children }: { children: ReactNode }) {
    const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 767px)').matches)
    const [desktopStarted, setDesktopStarted] = useState(!mobile)
    const [step, setStep] = useState(0)

    useEffect(() => {
        const query = window.matchMedia('(max-width: 767px)')
        const update = () => {
            setMobile(query.matches)
            if (!query.matches) setDesktopStarted(true)
        }
        query.addEventListener('change', update)
        return () => query.removeEventListener('change', update)
    }, [])

    return (
        <>
            {mobile && (
                <main aria-label="Incident replay" className="fixed inset-0 z-50 overflow-y-auto bg-slate-950 text-slate-100">
                    <div className="mx-auto max-w-md px-6 py-10 space-y-6">
                        <p className="text-xs font-semibold tracking-widest uppercase text-sky-300">Gridium · Synthetic replay</p>
                        <h1 className="text-3xl font-semibold tracking-tight">Household 0<br />Meter investigation</h1>
                        <section aria-live="polite" aria-atomic="true" className="rounded-2xl border border-slate-700 bg-slate-900 p-6 space-y-4">
                            <p className="text-sm text-sky-300">Step {step + 1} of {highlights.length}</p>
                            <progress className="w-full h-2 accent-sky-400" aria-label="Replay progress" value={step + 1} max={highlights.length} />
                            <h2 className="text-xl font-medium">{highlights[step][0]}</h2>
                            <p className="text-slate-300 leading-relaxed">{highlights[step][1]}</p>
                        </section>
                        <nav aria-label="Replay steps" className="flex justify-between gap-4">
                            <button className="px-5 py-3 rounded-xl border border-slate-600 disabled:opacity-40"
                                disabled={step === 0} onClick={() => setStep(step - 1)}>Back</button>
                            <button className="px-6 py-3 rounded-xl bg-sky-300 text-slate-950 font-semibold"
                                onClick={() => setStep((step + 1) % highlights.length)}>
                                {step === highlights.length - 1 ? 'Start over' : 'Next step'}
                            </button>
                        </nav>
                        <a className="block text-teal-300" href="/tour">Explore the 3D neighborhood →</a>
                        <p className="text-sm text-slate-400">Read-only sample. Open Gridium on a wider screen for the interactive dashboard.</p>
                    </div>
                </main>
            )}
            {desktopStarted && <div className="h-full" hidden={mobile} inert={mobile}>{children}</div>}
        </>
    )
}
