import { useState, useCallback, useRef, useEffect } from 'react'
import { Camera } from 'lucide-react'
import { API_ENDPOINTS } from './constants/api'
import { API } from './api/paths'
import { apiFetch } from './utils/apiClient'
import { forgetEngines, resumeSession, suspendSession } from './utils/session'
import { CALLER_KEY, callerTag, clearPerUserData, setViewsOwner, storedCaller, storeCaller } from './constants/storage'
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
// After an answer for this tab's user while another tab has recorded someone else: ask again in
// 1 s, at most 3 times in a row, then at the usual interval (the shared cookie makes the tabs agree).
const RECHECK_MS = 1000
const MAX_QUICK_RECHECKS = 3

function App() {
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [health, setHealth] = useState<HealthData | null>(null)
  const [metrics, setMetrics] = useState<MetricsData | null>(null)
  // Connected at least once: a session that ends after that (a gateway restart, a sign-out)
  // covers the views with the sign-in card but keeps them mounted, so signing in again finds each
  // view as it was (the Diagnostics log's place and pause, Live View's cells). Unmounting them
  // made every view start again from nothing once the session was back.
  const [wasConnected, setWasConnected] = useState(false)
  // The user the views were built for (health's `caller`, by its tag: a SHA-256). Someone else
  // signing in, in another tab of this browser, gets new views: none of the last user's (a log
  // that needs Write, say).
  const callerRef = useRef<string | null>(null)
  const [viewsKey, setViewsKey] = useState(0)
  // When this browser holds someone's Live View data, the views wait for the first answer: they
  // would otherwise show the last user's groups and events (and start their cameras) to whoever
  // this is, until that answer. With nothing stored, nothing of anyone's can show, so they don't.
  const [held, setHeld] = useState(() => storedCaller() !== null)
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
  // Answers in a row for this tab's user while another user is recorded (see checkHealth).
  const mismatchesRef = useRef(0)

  // onReturn: a check made because the tab is back in front (or another tab changed the user). It
  // is extra: its failure during an outage is not another failed attempt, and it leaves a pending
  // timed check where it is, so returning to the tab neither hastens nor postpones the banner.
  const checkHealth = useCallback(async (onReturn = false) => {
    const seq = ++sentRef.current
    let recheck = false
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
        const tag = callerTag(data.caller ?? '')
        const stored = storedCaller()
        // The user the views (and Live View's stored data) were made for: the one this page last
        // saw, or on its first answer the one recorded in this browser by an earlier page.
        const last = callerRef.current ?? stored
        if (last !== null && tag !== last) {
          // Another user: the views start again from nothing and their engines are dropped. What
          // the last user left in this browser (Live View's groups and event log) is cleared,
          // unless another tab has already done so for this user (it may hold their own by now).
          forgetEngines()
          if (stored !== tag) clearPerUserData()
          setViewsKey(k => k + 1)
          storeCaller(tag)
          mismatchesRef.current = 0
        } else if (stored === null) {
          // Nothing recorded (a first visit, or storage cleared): this user's data from now on.
          storeCaller(tag)
          mismatchesRef.current = 0
        } else if (stored !== tag) {
          // Still this tab's user, but another tab has recorded someone else since: an answer to a
          // check sent before that sign-in, or this tab is yet to hear of it. The record is left
          // alone (writing this user back would hand their Live View data to the other one, and
          // keeps this tab's writes blocked), and the user is asked again soon.
          recheck = mismatchesRef.current < MAX_QUICK_RECHECKS
          mismatchesRef.current++
        } else {
          mismatchesRef.current = 0
        }
        callerRef.current = tag
        setViewsOwner(tag)
        setHeld(false)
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

    // An extra check leaves a pending timed one alone; it sets one only if none is pending (the
    // timed check is in flight, its answer still to come). A recheck replaces it with a sooner one.
    if (onReturn && !recheck && healthTimerRef.current !== null) return
    if (healthTimerRef.current !== null) {
      window.clearTimeout(healthTimerRef.current)
    }
    healthTimerRef.current = window.setTimeout(() => {
      healthTimerRef.current = null
      checkHealth()
    }, recheck ? RECHECK_MS : intervalRef.current)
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
    // Another tab recorded a different user (or cleared storage): ask at once, even in the
    // background, so this tab stops treating the stored data as its user's.
    const onStorage = (e: StorageEvent) => {
      if (e.key === CALLER_KEY || e.key === null) checkHealth(true)
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('storage', onStorage)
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
    if (held) {
      // What the connection is doing, in the banner's words while it is down.
      return (
        // While the banner is up it is the one live region announcing the outage; this text only
        // shows it in the view's place.
        <div className="views-held" role={status === 'disconnected' ? undefined : 'status'}>
          <Camera size={32} className="views-held-icon" aria-hidden="true" />
          <p className="views-held-title">
            {status === 'disconnected' ? 'Unable to connect to the gateway. Retrying…' : 'Connecting to the gateway…'}
          </p>
        </div>
      )
    }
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
        {/* Mounted from the first render, empty until an outage: screen readers (NVDA, JAWS with
            Chrome) often miss a live region that is inserted with its text already in it, and
            announce a change in one that was already there. Unstyled while empty (no height). */}
        <div
          id="connection-status"
          className={status === 'disconnected' ? 'connection-banner' : undefined}
          role="status"
          aria-live="polite"
        >
          {status === 'disconnected' ? 'Unable to connect to Camera Driver gateway. Retrying...' : ''}
        </div>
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
