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
import { callerTag, setViewsOwner } from './constants/storage'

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
    localStorage.clear()
    setViewsOwner(null)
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

  it('a page loaded by another user (a full sign-in) clears what the last user left in this browser; the same user keeps it', async () => {
    const leftBy = (who: string) => {
      localStorage.setItem('camera-driver-caller', who)
      localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamA","message":"Stream started"}]')
      localStorage.setItem('camera-driver-grid-groups', '{"g1":{"name":"Yard"}}')
      localStorage.setItem('camera-driver-grid-group', 'g1')
      localStorage.setItem('camera-driver-grid-size', '3x3')
    }
    // The same user loads the page again: their data kept, the views made once.
    leftBy(callerTag('default:alice'))
    const first = render(<App />)
    await advance(0)
    expect(localStorage.getItem('camera-driver-grid-events')).not.toBeNull()
    expect(localStorage.getItem('camera-driver-grid-group')).toBe('g1')
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
    first.unmount()

    // Another user loads it: the views wait for the first answer, so they are made once, after the
    // last user's data is cleared.
    mounts.count = 0
    mounts.unmounts = 0
    leftBy(callerTag('default:alice'))
    caller = 'default:bob'
    render(<App />)
    await advance(0)
    expect(localStorage.getItem('camera-driver-grid-events')).toBeNull()
    expect(localStorage.getItem('camera-driver-grid-groups')).toBeNull()
    expect(localStorage.getItem('camera-driver-grid-group')).toBeNull()
    expect(localStorage.getItem('camera-driver-grid-size')).toBe('3x3')
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:bob'))
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
  })

  it('the browser keeps only a SHA-256 of who used the page, not their identity provider and id', async () => {
    render(<App />)
    await advance(0)
    const kept = localStorage.getItem('camera-driver-caller')
    // The reference digest from WebCrypto, which the test runtime has (a plain-http page does not).
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('default:alice'))
    expect(kept).toBe(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''))
    expect(Object.values({ ...localStorage }).join('|')).not.toContain('alice')
  })

  it('a page with someone\'s data stored shows no view until the first answer says who this is; with nothing stored it does not wait', async () => {
    // Nothing stored: the view is there at once.
    const first = render(<App />)
    expect(screen.queryByTestId('diagnostics')).toBeTruthy()
    first.unmount()
    await advance(0)

    // Alice's data stored, Bob's page: no view (nothing of hers) until the answer, then Bob's.
    mounts.count = 0
    mounts.unmounts = 0
    localStorage.setItem('camera-driver-caller', callerTag('default:alice'))
    localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamA","message":"Stream started"}]')
    caller = 'default:bob'
    render(<App />)
    expect(screen.queryByTestId('diagnostics')).toBeNull()
    expect(screen.getAllByRole('status').map(s => s.textContent)).toEqual(['', 'Connecting to the gateway…'])
    await advance(0)
    expect(screen.queryByTestId('diagnostics')).toBeTruthy()
    expect(localStorage.getItem('camera-driver-grid-events')).toBeNull()
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
  })

  it('another tab recording a different user is acted on at once, without clearing what that tab already kept for its user', async () => {
    render(<App />)
    await advance(0)
    expect(mounts.count).toBe(1)
    // Bob signs in in another tab, which clears Alice's data, records Bob and saves his own events.
    caller = 'default:bob'
    localStorage.setItem('camera-driver-caller', callerTag('default:bob'))
    localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamB","message":"Bob\'s"}]')
    await advance(1_000)
    expect(mounts.count).toBe(1)
    window.dispatchEvent(new StorageEvent('storage', { key: 'camera-driver-caller' }))
    await advance(0)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
    expect(localStorage.getItem('camera-driver-grid-events')).toContain('Bob')
  })

  // Extra checks (a tab return, another tab's record changing) every 4 s during an outage: none
  // counts as a failed attempt or moves the timed check, so the banner comes with the third timed
  // failure (5 s, 15 s, 35 s), neither sooner nor later.
  it.each([
    ['returning to the tab', () => window.dispatchEvent(new Event('focus'))],
    ['another tab recording a user', () => window.dispatchEvent(new StorageEvent('storage', { key: 'camera-driver-caller' }))],
  ])('%s every 4 s during an outage neither hastens nor holds back the banner: it shows by the third timed check, at 35 s', async (_what, extraCheck) => {
    render(<App />)
    await advance(0)
    healthStatus = 'network-error'
    let t = 0
    while (t < 36_000) {
      await advance(4_000)
      t += 4_000
      extraCheck()
      await advance(0)
      if (t < 32_000) expect(screen.queryByText(/Unable to connect/)).toBeNull()
    }
    expect(screen.queryByText(/Unable to connect/)).toBeTruthy()
  })

  it('the outage is announced by a live region that was there, empty, before it: the same element gets the text, and it is the only status with it', async () => {
    render(<App />)
    await advance(0)
    const region = document.getElementById('connection-status')
    expect(region?.getAttribute('role')).toBe('status')
    expect(region?.getAttribute('aria-live')).toBe('polite')
    expect(region?.textContent).toBe('')
    // Unstyled while connected (the banner's style would show an empty bar).
    expect(region?.classList.contains('connection-banner')).toBe(false)
    healthStatus = 'network-error'
    // Failures at 5 s, 15 s and 35 s: the third is the outage.
    await advance(35_000)
    expect(document.getElementById('connection-status')).toBe(region)
    expect(region?.textContent).toBe('Unable to connect to Camera Driver gateway. Retrying...')
    expect(region?.classList.contains('connection-banner')).toBe(true)
    expect(screen.getAllByRole('status').filter(s => /Unable to connect/.test(s.textContent ?? ''))).toEqual([region])
    // Back: the region stays, empty again.
    healthStatus = 200
    await advance(30_000)
    expect(document.getElementById('connection-status')).toBe(region)
    expect(region?.textContent).toBe('')
    expect(region?.classList.contains('connection-banner')).toBe(false)
  })

  it('held through an outage: the place of the view says what the banner says, not "Connecting"', async () => {
    localStorage.setItem('camera-driver-caller', callerTag('default:alice'))
    healthStatus = 'network-error'
    render(<App />)
    await advance(0)
    // The banner's region (empty until the outage) and the held text.
    expect(screen.getAllByRole('status').map(s => s.textContent)).toEqual(['', 'Connecting to the gateway…'])
    // Failures at 0 s, 10 s and 30 s: the third shows the banner.
    await advance(35_000)
    expect(screen.queryByText(/Unable to connect to Camera Driver gateway/)).toBeTruthy()
    expect(screen.getByText('Unable to connect to the gateway. Retrying…')).toBeTruthy()
    // One live region announces the outage: the banner (the held text is not a second one).
    expect(screen.getAllByRole('status').map(s => s.textContent)).toEqual(['Unable to connect to Camera Driver gateway. Retrying...'])
    expect(screen.queryByTestId('diagnostics')).toBeNull()
    // The gateway back: the view.
    healthStatus = 200
    await advance(30_000)
    expect(screen.queryByTestId('diagnostics')).toBeTruthy()
  })

  it('a late answer for this tab\'s user, after another tab recorded someone else, does not write this user back: their Live View data is not kept as the other\'s', async () => {
    render(<App />)
    await advance(0)
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:alice'))
    // The timed check (at 5 s), sent with Alice's cookie, is answered late.
    let release: () => void = () => {}
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise<Response>((resolve) => {
      release = () => resolve(reply(200, { status: 'ok', version: '4.0.0', caller: 'default:alice' }))
    }))
    await advance(5_000)
    // Meanwhile Bob signs in in another tab: it clears, records Bob and saves his events. (This tab
    // is in the background: its storage event is yet to come.)
    caller = 'default:bob'
    localStorage.setItem('camera-driver-caller', callerTag('default:bob'))
    localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamB","message":"Bob\'s"}]')
    release()
    await advance(0)
    // Alice's late answer: Bob stays recorded (so this tab's Live View still cannot write), and
    // Bob's data is untouched.
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:bob'))
    expect(localStorage.getItem('camera-driver-grid-events')).toContain('Bob')
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
    // Asked again within a second: Bob, so this tab's views start again for him, and his data,
    // already his, is kept.
    await advance(1_000)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:bob'))
    expect(localStorage.getItem('camera-driver-grid-events')).toContain('Bob')
  })

  it('while another tab\'s record stays someone else and this tab\'s answers stay its own user: exactly 3 quick rechecks at 1 s, then the usual 5 s', async () => {
    render(<App />)
    await advance(0)
    // Another tab records Bob; this tab's answers keep saying Alice (no storage event here).
    localStorage.setItem('camera-driver-caller', callerTag('default:bob'))
    const checkTimes: number[] = []
    let calls = vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('health')).length
    for (let t = 1; t <= 20; t++) {
      await advance(1_000)
      const now = vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('health')).length
      for (; calls < now; calls++) checkTimes.push(t)
    }
    // The timed check at 5 s finds the mismatch; rechecks at 6, 7 and 8 s; then every 5 s.
    expect(checkTimes).toEqual([5, 6, 7, 8, 13, 18])
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:bob'))
    expect(mounts).toEqual({ count: 1, unmounts: 0 })
  })

  // The seconds (from now) at which health checks go out over the next `seconds`, with `at(t)` run at
  // the start of each second t (before that second's timers fire).
  const checkTimesOver = async (seconds: number, at: (t: number) => void = () => {}) => {
    const healthCalls = () => vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('health')).length
    const times: number[] = []
    let calls = healthCalls()
    for (let t = 1; t <= seconds; t++) {
      at(t)
      await advance(1_000)
      for (const now = healthCalls(); calls < now; calls++) times.push(t)
    }
    return times
  }

  it('a second episode of another tab\'s record differing, after a match, gets its quick rechecks again', async () => {
    render(<App />)
    await advance(0)
    const record = (who: string) => localStorage.setItem('camera-driver-caller', callerTag(who))
    // Episode 1 from 0 s: checks at 5, then 6, 7, 8 (quick), then 13. At 14 s the other tab records
    // Alice again: the check at 18 s matches. At 19 s it records Bob again: the check at 23 s differs,
    // and the quick rechecks come back (24, 25, 26), then 31.
    const times = await checkTimesOver(32, (t) => {
      if (t === 1) record('default:bob')
      if (t === 14) record('default:alice')
      if (t === 19) record('default:bob')
    })
    expect(times).toEqual([5, 6, 7, 8, 13, 18, 23, 24, 25, 26, 31])
  })

  it('after this tab\'s user really changes, a new episode of the record differing gets its quick rechecks again', async () => {
    render(<App />)
    await advance(0)
    const record = (who: string) => localStorage.setItem('camera-driver-caller', callerTag(who))
    // Episode past the cap (5, 6, 7, 8, 13). At 14 s Bob signs in: the check at 18 s switches this
    // tab to Bob and records him. At 19 s another tab records Carol: the check at 23 s differs, and
    // the quick rechecks come (24, 25, 26), then 31.
    const times = await checkTimesOver(32, (t) => {
      if (t === 1) record('default:bob')
      if (t === 14) caller = 'default:bob'
      if (t === 19) record('default:carol')
    })
    expect(times).toEqual([5, 6, 7, 8, 13, 18, 23, 24, 25, 26, 31])
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
  })

  it('a storage event that finds the record differing, while a timed check is pending, rechecks at 1 s (not at the pending 5 s)', async () => {
    render(<App />)
    await advance(0)
    // At 0 s (the start of the first second) another tab records Bob and this tab hears of it; its
    // timed check is due at 5 s. The storage check answers Alice: rechecks 1, 2 and 3 s after it
    // (counted in seconds 1, 2, 3), then the usual 5 s (8 s), not the pending timed check at 5 s.
    const times = await checkTimesOver(10, (t) => {
      if (t === 1) {
        localStorage.setItem('camera-driver-caller', callerTag('default:bob'))
        window.dispatchEvent(new StorageEvent('storage', { key: 'camera-driver-caller' }))
      }
    })
    expect(times).toEqual([1, 1, 2, 3, 8])
  })

  it('a failure older than an answer already handled is dropped: it neither counts nor delays the next check', async () => {
    render(<App />)
    await advance(0)
    const healthCalls = () => vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('health')).length
    // The timer's check (at 5 s) is held, to fail later.
    let fail: () => void = () => {}
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
      fail = () => reject(new TypeError('Failed to fetch'))
    }))
    await advance(5_000)
    // A tab return is answered first: the next timed check is due 5 s on.
    window.dispatchEvent(new Event('focus'))
    await advance(0)
    const before = healthCalls()
    fail()
    await advance(0)
    await advance(5_000)
    expect(healthCalls()).toBe(before + 1)
  })

  it('an answer older than one already handled is dropped: the last user\'s late answer does not undo the new user\'s views', async () => {
    render(<App />)
    await advance(0)
    // The timer's check, sent with alice's cookie, is held.
    let release: () => void = () => {}
    vi.mocked(apiFetch).mockImplementationOnce(() => new Promise<Response>((resolve) => {
      release = () => resolve(reply(200, { status: 'ok', version: '4.0.0', caller: 'default:alice' }))
    }))
    await advance(5_000)
    // Bob signs in in another tab; this tab's return check is answered for bob.
    caller = 'default:bob'
    window.dispatchEvent(new Event('focus'))
    await advance(0)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
    localStorage.setItem('camera-driver-grid-events', '[{"camera":"CamB","message":"Stream started"}]')
    // Alice's late answer arrives: nothing changes.
    release()
    await advance(0)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
    expect(localStorage.getItem('camera-driver-grid-events')).not.toBeNull()
    expect(localStorage.getItem('camera-driver-caller')).toBe(callerTag('default:bob'))
    // Nor at the next check.
    await advance(5_000)
    expect(mounts).toEqual({ count: 2, unmounts: 1 })
  })

  it('returning to the tab during an outage is not a failed attempt: no faster back-off, no banner', async () => {
    render(<App />)
    await advance(0)
    healthStatus = 'network-error'
    await advance(5_000) // the first failed check: "connecting", the next in 10 s
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new Event('focus'))
      await advance(0)
    }
    expect(screen.queryByText(/Unable to connect/)).toBeNull()
    // The checks that do count: the second (10 s on) still not the banner, the third is.
    await advance(10_000)
    expect(screen.queryByText(/Unable to connect/)).toBeNull()
    await advance(20_000)
    expect(screen.queryByText(/Unable to connect/)).toBeTruthy()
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
