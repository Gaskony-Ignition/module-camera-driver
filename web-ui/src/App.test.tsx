/**
 * A session that ends after the app was connected (a gateway restart, a sign-out) covers the
 * views with the sign-in card but keeps them mounted: signing in again finds each view as it was.
 * The app used to swap the views for the card, so the Diagnostics log lost its place and its
 * pause, and asked for the log again from nothing (the 8.3.10 log-restart failure of d6436f3).
 */
import { render, screen, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import App from './App'
import { apiFetch } from './utils/apiClient'

vi.mock('./utils/apiClient', () => ({ apiFetch: vi.fn() }))
const mounts = { count: 0, unmounts: 0 }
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

let healthStatus = 200
const reply = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('App: a session that ends', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mounts.count = 0
    mounts.unmounts = 0
    healthStatus = 200
    localStorage.setItem('camera-driver-active-view', 'diagnostics')
    vi.mocked(apiFetch).mockReset().mockImplementation(async (url) =>
      String(url).includes('health') ? reply(healthStatus, { status: 'ok', version: '4.0.0' }) : reply(200, {}))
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
    expect(screen.getByRole('dialog', { name: 'Authentication Required' })).toBeTruthy()
    expect(screen.queryByTestId('diagnostics')).toBeTruthy()
    expect(document.querySelector('.app-outer-layout')?.hasAttribute('inert')).toBe(true)
    expect(document.querySelector('.app-outer-layout')?.getAttribute('aria-hidden')).toBe('true')

    // Signed in again: the card goes at the next check; the view was never unmounted.
    healthStatus = 200
    await advance(10_000)
    expect(screen.queryByRole('dialog', { name: 'Authentication Required' })).toBeNull()
    expect(document.querySelector('.app-outer-layout')?.hasAttribute('inert')).toBe(false)
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
  })

  it('signed out from the start: the sign-in card alone, with no layout behind it', async () => {
    healthStatus = 401
    render(<App />)
    await advance(0)
    expect(screen.getByText('Authentication Required')).toBeTruthy()
    expect(document.querySelector('.app-outer-layout')).toBeNull()
    expect(screen.queryByTestId('diagnostics')).toBeNull()
  })
})
