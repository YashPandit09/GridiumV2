import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { lazy, Suspense, useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import WebSocketProvider from './providers/WebSocketProvider'
import DashboardLayout from './components/layout/DashboardLayout'
import MobileGuard from './components/ui/MobileGuard'
import BootSplash from './components/ui/BootSplash'
import AccessGate from './AccessGate'
import './index.css'

const OverviewPage = lazy(() => import('./pages/OverviewPage'))
const AmmPage = lazy(() => import('./pages/AmmPage'))
const NodePage = lazy(() => import('./pages/NodePage'))
const ZkTerminalPage = lazy(() => import('./pages/ZkTerminalPage'))
const IntelligencePage = lazy(() => import('./pages/IntelligencePage'))
const ReplayPage = lazy(() => import('./pages/ReplayPage'))
const ComparisonPage = lazy(() => import('./pages/ComparisonPage'))
const AboutPage = lazy(() => import('./pages/AboutPage'))

// Full-screen intro component
function IntroScreen({ onComplete }: { onComplete: () => void }) {
  const [showText, setShowText] = useState(false)

  useEffect(() => {
    // Show text after brief delay
    const textTimer = setTimeout(() => setShowText(true), 300)
    // Complete after 2.5 seconds total
    const completeTimer = setTimeout(onComplete, 2500)
    return () => {
      clearTimeout(textTimer)
      clearTimeout(completeTimer)
    }
  }, [onComplete])

  return (
    <motion.div
      className="fixed inset-0 z-[100] bg-slate-950 flex items-center justify-center"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.6, ease: [0.23, 1, 0.32, 1] }}
    >
      <AnimatePresence>
        {showText && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            transition={{ duration: 0.4 }}
            className="text-center"
          >
            <h1 className="text-7xl font-bold text-white tracking-tight">Gridium</h1>
            <p className="text-blue-400 mt-4 text-lg tracking-[0.3em] uppercase">Autonomous Energy Network</p>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

function App() {
  const [showIntro, setShowIntro] = useState(true)
  const [showContent, setShowContent] = useState(false)

  useEffect(() => {
    if (!showIntro) {
      // Show content after intro fades
      const timer = setTimeout(() => setShowContent(true), 400)
      return () => clearTimeout(timer)
    }
  }, [showIntro])

  return (
    <MobileGuard>
      <BrowserRouter>
        <WebSocketProvider>
          <BootSplash />
          <AnimatePresence mode="wait">
            {showIntro && (
              <IntroScreen key="intro" onComplete={() => setShowIntro(false)} />
            )}
          </AnimatePresence>

          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: showContent ? 1 : 0 }}
            transition={{ duration: 0.8, ease: [0.23, 1, 0.32, 1] }}
            className="h-full"
          >
            <DashboardLayout>
              <Suspense fallback={<p role="status">Loading page…</p>}>
                <Routes>
                  <Route path="/" element={<Navigate to="/overview" replace />} />
                  <Route path="/overview" element={<OverviewPage />} />
                  <Route path="/amm" element={<AmmPage />} />
                  <Route path="/node/:id" element={<NodePage />} />
                  <Route path="/zk-terminal" element={<ZkTerminalPage />} />
                  <Route path="/intelligence" element={<IntelligencePage />} />
                  <Route path="/replay" element={<ReplayPage />} />
                  <Route path="/comparison" element={<ComparisonPage />} />
                  <Route path="/about" element={<AboutPage />} />
                </Routes>
              </Suspense>
            </DashboardLayout>
          </motion.div>
        </WebSocketProvider>
      </BrowserRouter>
    </MobileGuard>
  )
}

export default function Root() {
  return <AccessGate><App /></AccessGate>
}
