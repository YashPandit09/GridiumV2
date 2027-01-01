import { useLocation } from 'react-router-dom'
import { type ReactNode } from 'react'
import { useGridStore } from '../../store/useGridStore'
import TopNavbar from './TopNavbar'

export default function DashboardLayout({ children }: { children: ReactNode }) {
    const independent = ['/replay','/zk-terminal','/about','/comparison'].includes(useLocation().pathname)
    const ready = useGridStore(s => !!s.tick)
    return (
        <div className="h-full w-full bg-slate-950 text-slate-100 flex flex-col overflow-hidden">
            <TopNavbar />
            <div className="flex-1 flex overflow-hidden">
                <main className="flex-1 min-w-0 overflow-y-auto px-6 py-4">
                    {ready || independent ? children : <div className="flex h-full items-center justify-center text-slate-400">
                        Waiting for a complete frame · choose Mock or Replay to explore offline
                    </div>}
                </main>
            </div>
        </div>
    )
}
