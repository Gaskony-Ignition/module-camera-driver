import { useState, useCallback, useRef, useEffect } from 'react'
import { Camera } from 'lucide-react'
import { API_ENDPOINTS } from './constants/api'
import { API } from './api/paths'
import { apiFetch } from './utils/apiClient'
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
  const [activeView, setActiveView] = useState<string>(() => {
    const stored = localStorage.getItem(STORAGE_KEY) || 'dashboard'
    return stored === 'logs' ? 'diagnostics' : stored
  })
  const healthTimerRef = useRef<number | null>(null)
  const metricsTimerRef = useRef<number | null>(null)
  const attemptsRef = useRef(0)
  const intervalRef = useRef(5000)

  const checkHealth = useCallback(async () => {
    try {
      const res = await apiFetch(API_ENDPOINTS.health)

      // 403: signed in, but without the gateway's Read permission; the same screen applies.
      if (res.status === 401 || res.status === 403) {
        setStatus('auth_required')
        intervalRef.current = 10000
      } else if (res.ok) {
        const data: HealthData = await res.json()
        setHealth(data)
        setStatus('connected')
        attemptsRef.current = 0
        intervalRef.current = 5000
      } else {
        throw new Error(`HTTP ${res.status}`)
      }
    } catch {
      attemptsRef.current++
      if (attemptsRef.current > 2) {
        setStatus('disconnected')
        setMetrics(null)
      } else {
        setStatus('connecting')
      }
      intervalRef.current = Math.min(5000 * Math.pow(2, attemptsRef.current), 30000)
    }

    if (healthTimerRef.current) {
      window.clearTimeout(healthTimerRef.current)
    }
    healthTimerRef.current = window.setTimeout(checkHealth, intervalRef.current)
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
    return () => {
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

  if (status === 'auth_required') {
    return (
      <div className="app-wrapper">
        <div className="app-container">
          <div className="auth-required-overlay">
            <div className="auth-required-card">
              <div className="auth-module-identity">
                <Camera size={32} />
                <span>Camera Driver</span>
              </div>
              <div className="auth-divider" />
              <div className="auth-icon">&#128274;</div>
              <h2>Authentication Required</h2>
              <p>You must be logged in to the Ignition Gateway, as a user with its Read permission, to use this module.</p>
              <a href="/web/login" target="_top" className="auth-login-btn">
                Log In to Gateway
              </a>
            </div>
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
      <div className="app-wrapper">
        <a href="#main-content" className="skip-link">Skip to main content</a>
        {status === 'disconnected' && (
          <div className="connection-banner" role="status" aria-live="polite">
            Unable to connect to Camera Driver gateway. Retrying...
          </div>
        )}
        <div className="app-outer-layout">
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
