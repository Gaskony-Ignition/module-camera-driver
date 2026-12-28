import { useState, useCallback, useRef, useEffect } from 'react'
import { Camera } from 'lucide-react'
import { API_ENDPOINTS } from './constants/api'
import { API } from './api/paths'
import { apiFetch } from './utils/apiClient'
import { forgetEngines, resumeSession, suspendSession } from './utils/session'
import { clearPerUserData, storedCaller, storeCaller } from './constants/storage'
import type { HealthData, MetricsData } from './types/device'
import Sidebar from './components/Sidebar'
import StatusBar from './components/StatusBar'
import DashboardView from './components/DashboardView'
import CamerasView from './components/CamerasView'
import LiveGridView from './components/LiveGridView'
import DiagnosticsView from './components/DiagnosticsView'
import ErrorBoundary from './components/ErrorBoundary'
import './App.scss'

type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'auth_required'

const STORAGE_KEY = 'camera-driver-active-view'

function App() {
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [health, setHealth] = useState<HealthData | null>(null)
  const [metrics, setMetrics] = useState<MetricsData | null>(null)
  // Connected at least once: a session that ends after that (a gateway restart, a sign-out)
  // covers the views with the sign-in card but keeps them mounted, so signing in again finds each
  // view as it was (the Diagnostics log's place and pause, Live View's cells). Unmounting them
  // made every view start again from nothing once the session was back.
  const [wasConnected, setWasConnected] = useState(false)
  // The user the views were built for (health's `caller`). Someone else signing in, in another tab
  // of this browser, gets new views: none of the last user's (a log that needs Write, say).
  const callerRef = useRef<string | null>(null)
  const [viewsKey, setViewsKey] = useState(0)
  const cardLinkRef = useRef<HTMLAnchorElement>(null)
  const [activeView, setActiveView] = useState<string>(() => {
    const stored = localStorage.getItem(STORAGE_KEY) || 'dashboard'
    return stored === 'logs' ? 'diagnostics' : stored
  })
  const healthTimerRef = useRef<number | null>(null)
  const metricsTimerRef = useRef<number | null>(null)
  const attemptsRef = useRef(0)
  const intervalRef = useRef(5000)
  // Health checks can overlap (the timer's and a tab return's), and their answers can arrive out of
  // order: one sent with the last user's cookie answered after one sent with the new user's. Each
  // check is numbered, and an answer older than the newest one handled is dropped.
  const sentRef = useRef(0)
  const handledRef = useRef(0)

  // onReturn: a check made because the tab is back in front. Its failure during an outage is not
  // another failed attempt: returning to the tab does not hasten the back-off or the banner.
  const checkHealth = useCallback(async (onReturn = false) => {
    const seq = ++sentRef.current
    try {
      const res = await apiFetch(API_ENDPOINTS.health)
      const data: HealthData | null = res.ok ? await res.json() : null
      if (seq < handledRef.current) return
      handledRef.current = seq

      // 403: signed in, but without the gateway's Read permission; the same screen applies.
      if (res.status === 401 || res.status === 403) {
        setStatus('auth_required')
        // Live video stops while the session has ended; it starts again after the next 200.
        suspendSession()
        intervalRef.current = 10000
      } else if (data) {
        const caller = data.caller ?? ''
        // The user the views (and Live View's stored data) were made for: the one this page last
        // saw, or on its first answer the one recorded in this browser by an earlier page.
        const last = callerRef.current ?? storedCaller()
        if (last !== null && caller !== last) {
          // Another user: the views start again from nothing, their engines are dropped, and
          // what the last user left in this browser (Live View's groups and event log) is cleared.
          // On a page's first answer the views have already read that data, so they too start again.
          forgetEngines()
          clearPerUserData()
          setViewsKey(k => k + 1)
        }
        callerRef.current = caller
        storeCaller(caller)
        resumeSession()
        setHealth(data)
        setStatus('connected')
        setWasConnected(true)
        attemptsRef.current = 0
        intervalRef.current = 5000
      } else {
        throw new Error(`HTTP ${res.status}`)
      }
    } catch {
      if (seq < handledRef.current) return
      handledRef.current = seq
      if (!onReturn) attemptsRef.current++
      // A session that has ended stays covered until a health check is answered: a network error
      // or a 5xx says nothing about the session coming back.
      setStatus(prev => prev === 'auth_required' ? prev : attemptsRef.current > 2 ? 'disconnected' : 'connecting')
      if (attemptsRef.current > 2) {
        setMetrics(null)
      }
      intervalRef.current = Math.min(5000 * Math.pow(2, attemptsRef.current), 30000)
    }

    if (healthTimerRef.current) {
      window.clearTimeout(healthTimerRef.current)
    }
    healthTimerRef.current = window.setTimeout(() => checkHealth(), intervalRef.current)
  }, [])

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await apiFetch(API.metrics)
      if (res.ok) {
        const data: MetricsData = await res.json()
        setMetrics(data)
      }
    } catch {
      // metrics are non-critical — ignore errors
    }
    metricsTimerRef.current = window.setTimeout(fetchMetrics, 10000)
  }, [])

  useEffect(() => {
    checkHealth()
    fetchMetrics()
    // Back on this tab (signed in or out, perhaps as someone else, in another one): ask at once,
    // so the views are covered, or started again for another user, without waiting for the next
    // check (up to 5 s, or 30 s on an outage).
    const onReturn = () => {
      if (document.visibilityState === 'visible') checkHealth(true)
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
      if (healthTimerRef.current) window.clearTimeout(healthTimerRef.current)
      if (metricsTimerRef.current) window.clearTimeout(metricsTimerRef.current)
    }
  }, [checkHealth, fetchMetrics])

  const handleViewChange = useCallback((view: string) => {
    setActiveView(view)
    localStorage.setItem(STORAGE_KEY, view)
  }, [])

  const handleRefresh = useCallback(() => {
    checkHealth()
    fetchMetrics()
  }, [checkHealth, fetchMetrics])

  const signedOut = status === 'auth_required'

  // The card takes the focus when it covers the views (focus inside them would otherwise fall to
  // the page body), so a keyboard user is on "Log In to Gateway".
  useEffect(() => {
    if (signedOut && wasConnected) cardLinkRef.current?.focus()
  }, [signedOut, wasConnected])

  const authCard = (
            <div className="auth-required-card">
              <div className="auth-module-identity">
                <Camera size={32} />
                <span>Camera Driver</span>
              </div>
              <div className="auth-divider" />
              <div className="auth-icon">&#128274;</div>
              <h2>Authentication Required</h2>
              <p>You must be logged in to the Ignition Gateway, as a user with its Read permission, to use this module.</p>
              <a href="/web/login" target="_top" className="auth-login-btn" ref={cardLinkRef}>
                Log In to Gateway
              </a>
            </div>
  )

  if (status === 'auth_required' && !wasConnected) {
    return (
      <div className="app-wrapper">
        <div className="app-container">
          <div className="auth-required-overlay">
            {authCard}
          </div>
        </div>
      </div>
    )
  }

  const renderActiveView = () => {
    switch (activeView) {
      case 'cameras':
        return <CamerasView onViewChange={handleViewChange} />
      case 'grid':
        return <LiveGridView />
      case 'diagnostics':
        return <DiagnosticsView />
      default:
        return <DashboardView health={health} metrics={metrics} onViewChange={handleViewChange} onRefresh={handleRefresh} />
    }
  }

  return (
    <ErrorBoundary>
      <div className={`app-wrapper${signedOut ? ' app-wrapper--signed-out' : ''}`}>
        {/* Not while the views are covered: it would show over the card and lead into them. */}
        {!signedOut && <a href="#main-content" className="skip-link">Skip to main content</a>}
        {status === 'disconnected' && (
          <div className="connection-banner" role="status" aria-live="polite">
            Unable to connect to Camera Driver gateway. Retrying...
          </div>
        )}
        {signedOut && (
          <div className="auth-required-overlay auth-required-overlay--over" role="dialog" aria-modal="true" aria-label="Authentication Required">
            {authCard}
          </div>
        )}
        <div key={viewsKey} className="app-outer-layout" aria-hidden={signedOut || undefined} {...(signedOut ? { inert: '' } : {})}>
          <Sidebar
            activeView={activeView}
            onViewChange={handleViewChange}
            moduleVersion={health?.version}
          />
          <div className="app-content-area">
            <main id="main-content" className="content-area" tabIndex={-1}>
              {renderActiveView()}
            </main>
            <StatusBar health={health} />
          </div>
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default App
