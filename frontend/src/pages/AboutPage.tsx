import { motion } from 'framer-motion'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

function SidebarCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="bg-[#171A21]/60 border border-[#2A2E39]/60 rounded-xl p-6">
      <h3 className="text-sm font-bold text-[#4DA3FF] uppercase tracking-wider mb-4">{title}</h3>
      {children}
    </div>
  )
}

function Section({ title, icon, children, border = true }: { title: string; icon: string; children: ReactNode; border?: boolean }) {
  return (
    <section>
      <h2 className={`text-2xl font-bold text-slate-100 flex items-center gap-3 mb-4 pb-2 ${border ? 'border-b border-slate-800' : ''}`}>
        <span>{icon}</span>
        {title}
      </h2>
      <div className="space-y-4">
        {children}
      </div>
    </section>
  )
}

export default function AboutPage() {
  const navigate = useNavigate()

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
      className="min-h-screen bg-[#0F1115] overflow-y-auto w-full pb-20"
    >
      <div className="max-w-6xl mx-auto w-full px-6 lg:px-12 pt-12">
        {/* Back button */}
        <motion.button
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.1 }}
          onClick={() => navigate('/overview')}
          className="inline-flex items-center gap-2
            text-[11px] text-[#9DA7B3] hover:text-[#4DA3FF] transition-colors
            group font-mono uppercase tracking-widest"
        >
          <svg className="w-3.5 h-3.5 group-hover:-translate-x-1 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Return to Command Center
        </motion.button>

        {/* Hero */}
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, delay: 0.15 }}
          className="mt-8"
        >
          <h1 className="text-5xl md:text-6xl font-extrabold text-white tracking-tight mb-4">
            The Gridium Protocol
          </h1>
          <p className="text-xl md:text-2xl text-[#4DA3FF] font-mono uppercase tracking-widest">
            The Theory of Everything
          </p>
        </motion.div>
      </div>

      {/* Main two-column content */}
      <div className="w-full mt-12 flex flex-col lg:flex-row lg:justify-between">
        {/* LEFT COLUMN - Story */}
        <div className="lg:w-3/5 px-6 lg:pl-12 flex flex-col gap-10">
          <Section title="The Problem: The Dinosaur Grid" icon="🦖">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Imagine the traditional power grid as a giant, clumsy dinosaur. A massive power plant
              sits miles away, pumping electricity in one direction to millions of homes. If a tree
              falls on the main power line, or the plant fails, the whole city goes dark.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              If you put solar panels on your roof, the dinosaur doesn't let you sell your extra
              sunlight directly to your neighbor. You have to sell it back for pennies, and they
              sell it to your neighbor for a massive profit.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              <span className="text-[#4DA3FF] font-semibold">Gridium fixes this</span> by chopping
              the dinosaur into tiny, self-sustaining neighborhoods called{' '}
              <span className="text-slate-100 font-semibold">"Microgrids."</span>
            </p>
          </Section>

          <Section title="The Solution: Autonomous Neighbors" icon="🏘️">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Imagine a neighborhood of 15 houses. Some have solar panels and batteries; some just
              consume power. We call them{' '}
              <span className="text-emerald-400 font-semibold">"Prosumers"</span> (Producers + Consumers).
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Instead of relying on the giant power plant, these houses are wired together. When House A
              has excess sun, the simulation can send power to House B running its air conditioning.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              But how do they agree on a price? And how do we stop the grid from crashing when
              everyone's solar panels stop working at the exact same time?
            </p>
          </Section>

          <Section title="The Market: The Vending Machine" icon="🏪">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              To let houses trade without waiting for a counterparty, the lab runs an <span className="text-blue-400 font-semibold">Automated Market Maker (AMM)</span> with simulated balances.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Spare energy can be sold into the pool and shortfalls bought from it. A separate local blockchain drill checks that token balances agree with one settlement.
            </p>
          </Section>

          <section>
            <h2 className="text-2xl font-bold text-slate-100 flex items-center gap-3 mb-4 pb-2 border-b border-slate-800">
              <span>🧠</span>
              The Brain: The Fee Controller
            </h2>
            <div className="space-y-4">
              <p className="text-base md:text-lg text-slate-300 leading-relaxed">
                A vending machine is great, but energy is physical. If everyone buys power at 6:00 PM
                when the sun goes down, the machine empties out and the neighborhood suffers a blackout.
              </p>
              <p className="text-base md:text-lg text-slate-300 leading-relaxed">
                A fee controller watches load, generation, the pool and battery charge, and picks a fee
                between 0.1% and 5%. You can compare a
                <span className="text-purple-400 font-semibold"> learned model</span> with a fixed fee and a simple rule.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 bg-[#0F1115] border border-[#2A2E39] rounded-xl">
                  <p className="text-xs text-purple-400 uppercase tracking-widest font-mono mb-2">Cloud Cover</p>
                  <p className="text-base md:text-lg text-slate-300 leading-relaxed">The rule raises the fee when there is a shortfall, up to 3%</p>
                </div>
                <div className="p-4 bg-[#0F1115] border border-[#2A2E39] rounded-xl">
                  <p className="text-xs text-emerald-400 uppercase tracking-widest font-mono mb-2">Sunny Day</p>
                  <p className="text-base md:text-lg text-slate-300 leading-relaxed">The rule lowers the fee when there is a surplus, never below 0.1%</p>
                </div>
              </div>
              <p className="text-base md:text-lg text-purple-400 font-semibold leading-relaxed">
                The fee changes how households choose to trade. It cannot create energy.
              </p>
            </div>
          </section>

          <Section title="The Shield: A Narrow Proof" icon="🛡️">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Household energy use is private. The lab includes one zero-knowledge proof (zk-SNARK) that shows a surplus equals generation minus use without revealing either input.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              It proves the subtraction only. It does not prove the meter reading is true, and the dashboard still receives readings through telemetry. Deposits run on a disposable local chain.
            </p>
          </Section>

          <Section title="The Stress Test: The Chaos Engine" icon="⚡">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              The Chaos Engine triggers cloud cover, demand spikes, a questionable meter report and a failed delivery.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Rules flag suspect readings and an operator can hold a settlement while the simulated households keep consuming power.
            </p>
          </Section>

          <section>
            <div className="pt-6 border-t border-slate-800">
              <p className="text-xl md:text-2xl font-bold text-slate-100">
                Gridium isn't just a dashboard.
              </p>
              <p className="text-lg md:text-xl font-medium text-[#4DA3FF] font-mono mt-2">
                It is a living, breathing, AI-governed economy.
              </p>
            </div>
          </section>
          <Section title="What this lab does not claim" icon="📏">
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Every reading and balance is synthetic. No real meters, money or power equipment are connected.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              In controlled runs the trained DDPG controller left more energy unmet than a fixed 134 bps fee, while a simple rule did better than both. The Comparison page shows the recorded results.
            </p>
            <p className="text-base md:text-lg text-slate-300 leading-relaxed">
              Nothing here has had a professional security audit, and local load timings say nothing about public capacity.
            </p>
          </Section>
        </div>

        {/* RIGHT COLUMN - Tech Stack Sidebar */}
        <div className="lg:w-2/5 px-6 lg:pr-12 lg:pl-6">
          <div className="sticky top-8 flex flex-col gap-5">
            <SidebarCard title="🔧 Tech Stack">
              <div className="space-y-2 text-sm text-[#9DA7B3]">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>React + TypeScript</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>Tailwind CSS</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>Framer Motion</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>Three.js / R3F</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>Zustand</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#4DA3FF]" />
                  <span>WebSocket</span>
                </div>
              </div>
            </SidebarCard>

            <SidebarCard title="🤖 ML Models">
              <div className="space-y-3 text-base text-[#9DA7B3]">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-purple-400" />
                  <span>DDPG Agent</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-purple-400" />
                  <span>Reinforcement Learning</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-purple-400" />
                  <span>Actor-Critic</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-purple-400" />
                  <span>Experience Replay</span>
                </div>
              </div>
            </SidebarCard>

            <SidebarCard title="📊 Dataset">
              <div className="space-y-3 text-base text-[#9DA7B3]">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>15 Prosumer Nodes</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>Synthetic generation data</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>Load Patterns</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span>Battery SOC</span>
                </div>
              </div>
            </SidebarCard>

            <SidebarCard title="⚡ Live">
              <div className="space-y-3 text-base text-[#9DA7B3]">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>WebSocket Updates</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>Simulated AMM quotes</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>3D Visualization</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  <span>Local proof drill</span>
                </div>
              </div>
            </SidebarCard>
          </div>
        </div>
      </div>
    </motion.div>
  )
}

