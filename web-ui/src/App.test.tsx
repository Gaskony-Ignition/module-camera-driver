/**
 * A session that ends after the app was connected (a gateway restart, a sign-out) covers the
 * views with the sign-in card but keeps them mounted: signing in again finds each view as it was.
 * The app used to swap the views for the card, so the Diagnostics log lost its place and its
 * pause, and asked for the log again from nothing (the 8.3.10 log-restart failure of d6436f3).
 * While covered (review r14): the card stays until a health check is answered, whatever else
 * fails; live video stops and starts again after; another user signing in gets new views; the
 * skip link is gone and the card's link has the focus.
 */
import { render, screen, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import App from './App'
import { apiFetch } from './utils/apiClient'
import { resetSessionForTest, trackEngine, trackedForTest } from './utils/session'

vi.mock('./utils/apiClient', () => ({ apiFetch: vi.fn() }))
const mounts = { count: 0, unmounts: 0 }
// A stand-in view that runs one stream engine (start/stop counted) for as long as it is mounted.
const engine = { start: vi.fn(), stop: vi.fn() }
vi.mock('./components/DiagnosticsView', async () => {
  const React = await import('react')
  return {
    default: function DiagnosticsStub() {
      React.useEffect(() => {
        mounts.count++
        return () => { mounts.unmounts++ }
      }, [])
      return <div data-testid="diagnostics">diagnostics</div>
    },
  }
})

let healthStatus: number | 'network-error' = 200
let caller = 'default:alice'
const reply = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const dialog = () => screen.queryByRole('dialog', { name: 'Authentication Required' })
const layout = () => document.querySelector('.app-outer-layout')

describe('App: a session that ends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetSessionForTest()
    mounts.count = 0
    mounts.unmounts = 0
    engine.start.mockClear()
    engine.stop.mockClear()
    healthStatus = 200
    caller = 'default:alice'
    localStorage.setItem('camera-driver-active-view', 'diagnostics')
    vi.mocked(apiFetch).mockReset().mockImplementation(async (url) => {
      if (!String(url).includes('health')) return reply(200, {})
      if (healthStatus === 'network-error') throw new TypeError('Failed to fetch')
      return reply(healthStatus, { status: 'ok', version: '4.0.0', caller })
    })
  })
  afterEach(() => { vi.useRealTimers() })

  it('after the app was connected: the sign-in card covers the views, which stay mounted, and signing in again finds the same view', async () => {
    render(<App />)
    await advance(0)
    expect(screen.getByTestId('diagnostics')).toBeTruthy()
    expect(mounts.count).toBe(1)

    // The session ends: the next health check is refused.
    healthStatus = 401
    await advance(5_000)
    expect(dialog()).toBeTruthy()
    expect(screen.queryByTestId('diagnostics')).toBeTruthy()
    expect(layout()?.hasAttribute('inert')).toBe(true)
    expect(layout()?.getAttribute('aria-hidden')).toBe('true')

    // Signed in again: the card goes at the next check; the view was never unmounted.
    healthStatus = 200
    await advance(10_000)
    expect(dialog()).toBeNull()
    expect(layout()?.hasAttribute('inert')).toBe(false)
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
  })

  it('signed out from the start: the sign-in card alone, with no layout behind it', async () => {
    healthStatus = 401
    render(<App />)
    await advance(0)
    expect(screen.getByText('Authentication Required')).toBeTruthy()
    expect(layout()).toBeNull()
    expect(screen.queryByTestId('diagnostics')).toBeNull()
  })

  it('a failed health check while covered (a network error, the gateway going down) leaves the card up until a check is answered', async () => {
    render(<App />)
    await advance(0)
    healthStatus = 401
    await advance(5_000)
    expect(dialog()).toBeTruthy()
    healthStatus = 'network-error'
    // 10 s, then 10, 20, 40 s with the back-off: four failed checks, the card up through all.
    for (const wait of [10_000, 10_000, 20_000, 40_000]) {
      await advance(wait)
      expect(dialog()).toBeTruthy()
      expect(layout()?.hasAttribute('inert')).toBe(true)
    }
    healthStatus = 200
    await advance(30_000)
    expect(dialog()).toBeNull()
  })

  it('another user signing in (another tab) gets new views, not the last user\'s', async () => {
    render(<App />)
    await advance(0)
    healthStatus = 401
    await advance(5_000)
    healthStatus = 200
    caller = 'default:bob'
    await advance(10_000)
    expect(dialog()).toBeNull()
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
    // The same user again later keeps them.
    healthStatus = 401
    await advance(5_000)
    healthStatus = 200
    await advance(10_000)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
  })

  it('live video stops while covered and starts again once the session is back', async () => {
    render(<App />)
    await advance(0)
    // A view's engine, running (as GridCell and InlineStream track theirs).
    engine.start()
    trackEngine(engine)
    engine.start.mockClear()
    healthStatus = 401
    await advance(5_000)
    expect(engine.stop).toHaveBeenCalledTimes(1)
    expect(trackedForTest()).toEqual({ running: 0, suspended: 1 })
    healthStatus = 200
    await advance(10_000)
    expect(engine.start).toHaveBeenCalledTimes(1)
    expect(trackedForTest()).toEqual({ running: 1, suspended: 0 })
  })

  it('the card takes the focus once, when it appears: moved elsewhere, it is not taken back by later checks or renders', async () => {
    render(<App />)
    await advance(0)
    healthStatus = 401
    await advance(5_000)
    expect(document.activeElement?.textContent?.trim()).toBe('Log In to Gateway')
    ;(document.activeElement as HTMLElement).blur()
    expect(document.activeElement).toBe(document.body)
    // Two more refused checks (10 s each) and a metrics answer (a re-render) in between.
    await advance(20_000)
    expect(document.activeElement).toBe(document.body)
  })

  it('another user signing in clears what the last one left in this browser: Live View\'s groups and event log', async () => {
    localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamA","message":"Stream started"}]')
    localStorage.setItem('camera-driver-grid-groups', '{"g1":{"name":"Yard"}}')
    localStorage.setItem('camera-driver-grid-group', 'g1')
    localStorage.setItem('camera-driver-grid-size', '3x3')
    render(<App />)
    await advance(0)
    // The same user again keeps them.
    await advance(5_000)
    expect(localStorage.getItem('camera-driver-grid-events')).not.toBeNull()
    caller = 'default:bob'
    await advance(5_000)
    expect(localStorage.getItem('camera-driver-grid-events')).toBeNull()
    expect(localStorage.getItem('camera-driver-grid-groups')).toBeNull()
    expect(localStorage.getItem('camera-driver-grid-group')).toBeNull()
    // Layout, not the user's: kept.
    expect(localStorage.getItem('camera-driver-grid-size')).toBe('3x3')
  })

  it('another user who signed in in another tab is noticed as soon as this tab is back, not at the next check', async () => {
    render(<App />)
    await advance(0)
    expect(mounts.count).toBe(1)
    caller = 'default:bob'
    await advance(1_000)
    expect(mounts.count).toBe(1)
    window.dispatchEvent(new Event('focus'))
    await advance(0)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
  })

  it('while covered: no skip link into the views, and the card\'s link has the focus', async () => {
    render(<App />)
    await advance(0)
    expect(screen.getByText('Skip to main content')).toBeTruthy()
    healthStatus = 401
    await advance(5_000)
    expect(screen.queryByText('Skip to main content')).toBeNull()
    expect(document.activeElement?.textContent?.trim()).toBe('Log In to Gateway')
    healthStatus = 200
    await advance(10_000)
    expect(screen.getByText('Skip to main content')).toBeTruthy()
  })
})
