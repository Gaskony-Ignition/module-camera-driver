/**
 * The Diagnostics log panel on fake timers, with the real apiClient and `fetch` stubbed, so the
 * 10 s poll and the request timeouts run as they do in the browser (DiagnosticsView.test.tsx
 * mocks apiClient and uses real timers).
 *
 * - The CSRF session request (GET /data/app/session) has a timeout and a failed one is not
 *   cached: before 4.0.0 one that never answered hung every later log refresh, Refresh and PTZ
 *   command until the page was reloaded (review r4 finding 1).
 * - A poll that comes while a refresh runs is skipped, not queued for a re-run as a Refresh is
 *   (review r4 finding 2).
 *
 * AbortSignal.timeout runs on Node's own timers, which fake timers do not reach; here it is an
 * AbortController aborted by the faked setTimeout, so a timeout fires when the test advances the
 * clock past it.
 */
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { LogEntry } from '../types/device'

const entry = (id: number): LogEntry => ({
  id, timestampMs: 1_700_000_000_000 + id, level: 'INFO', logger: 'com.gaskony.camera.gateway.device.CameraDevice',
  source: 'CameraDevice', message: `INFO line ${id}`,
})
let gatewayLog: LogEntry[] = []
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response
// The route as GatewayLogHandler answers it (DiagnosticsView.test.tsx has the full model).
const logAnswer = (url: string) => {
  const q = new URL(url, 'http://gw').searchParams
  const after = Number(q.get('after') || 0)
  const lines = Number(q.get('lines') || 100)
  const entries = after > 0 ? gatewayLog.filter((e) => e.id > after).slice(0, lines) : gatewayLog.slice(-lines).reverse()
  return json({ success: true, entries, hasMore: entries.length >= lines, newestId: gatewayLog.length ? gatewayLog[gatewayLog.length - 1].id : 0, logCreated: '2026-12-26 03:43:04' })
}

// Session requests the gateway leaves unanswered (it took the connection and never replied):
// such a request ends only when its signal aborts.
let sessionStalls = 0
// Session requests answered with an error status (a gateway still starting: 503).
let sessionErrors = 0
// A log request the test holds until release() is called.
let held: Promise<void> | null = null
const hold = () => {
  let release!: () => void
  held = new Promise<void>((r) => { release = r })
  return () => release()
}

const aborted = (signal: AbortSignal | null | undefined) => new Promise<never>((_, reject) => {
  signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('aborted', 'AbortError')))
})
const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url.includes('/data/app/session')) {
    if (sessionStalls > 0) {
      sessionStalls--
      return aborted(init?.signal)
    }
    if (sessionErrors > 0) {
      sessionErrors--
      return { ok: false, status: 503, json: async () => ({}) } as unknown as Response
    }
    return json({ csrfToken: 'tok' })
  }
  if (url.includes('/logs/gateway')) {
    if (held) {
      const gate = held
      held = null
      await Promise.race([gate, aborted(init?.signal)])
    }
    return logAnswer(url)
  }
  // /diagnostics: not under test.
  return { ok: false, status: 503, json: async () => ({}) } as unknown as Response
})

const callsTo = (part: string) => fetchStub.mock.calls.filter(([u]) => String(u).includes(part))
const logCalls = () => callsTo('/logs/gateway')
const headersOf = (call: Parameters<typeof fetchStub>) => (call[1]?.headers ?? {}) as Record<string, string>
const rows = () => document.querySelectorAll('.diag-logs-entry')
// Runs timers due in the next `ms` and the promises they settle, inside act.
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('DiagnosticsView log panel on fake timers (real apiClient)', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const c = new AbortController()
      setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return c.signal
    })
    vi.stubGlobal('fetch', fetchStub)
    fetchStub.mockClear()
    gatewayLog = [1, 2, 3, 4, 5, 6].map(entry)
    sessionStalls = 0
    sessionErrors = 0
    held = null
    // apiClient caches the token per page: each case starts from a fresh module.
    vi.resetModules()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a session request that never answers times out and is not kept: the log still loads and a later Refresh asks for the token again', async () => {
    sessionStalls = 1
    const { default: View } = await import('./DiagnosticsView')
    render(<View />)
    await advance(0)
    // The first refresh waits on the session request; nothing has gone to the log yet.
    expect(callsTo('/data/app/session')).toHaveLength(1)
    expect(logCalls()).toHaveLength(0)
    await advance(4_900)
    expect(logCalls()).toHaveLength(0)
    // At 5 s the session request is given up: the refresh goes on without a token.
    await advance(200)
    expect(logCalls()).toHaveLength(1)
    expect(headersOf(logCalls()[0])).toEqual({})
    expect(rows()).toHaveLength(6)

    // The stalled answer was not cached: a Refresh asks for the token again, gets one this time,
    // and its log request goes out with it.
    gatewayLog.push(entry(7))
    fireEvent.click(screen.getByTitle('Refresh'))
    await advance(0)
    expect(callsTo('/data/app/session')).toHaveLength(2)
    expect(logCalls()).toHaveLength(2)
    expect(String(logCalls()[1][0])).toContain('after=6')
    expect(headersOf(logCalls()[1])).toEqual({ 'X-CSRF-Token': 'tok' })
    expect(rows()).toHaveLength(7)
  })

  it('a session request answered with an error status is not kept either: the next Refresh asks for the token again', async () => {
    sessionErrors = 1
    const { default: View } = await import('./DiagnosticsView')
    render(<View />)
    await advance(0)
    expect(logCalls()).toHaveLength(1)
    expect(headersOf(logCalls()[0])).toEqual({})
    fireEvent.click(screen.getByTitle('Refresh'))
    await advance(0)
    expect(callsTo('/data/app/session')).toHaveLength(2)
    expect(logCalls()).toHaveLength(2)
    expect(headersOf(logCalls()[1])).toEqual({ 'X-CSRF-Token': 'tok' })
  })

  it('a 10 s poll that comes while a Refresh is held is skipped: no request is made for it once the Refresh ends', async () => {
    const { default: View } = await import('./DiagnosticsView')
    render(<View />)
    await advance(0)
    expect(logCalls()).toHaveLength(1)
    expect(rows()).toHaveLength(6)

    // Just before the 10 s poll, a Refresh whose log request the gateway holds.
    await advance(9_900)
    const release = hold()
    gatewayLog.push(entry(7))
    fireEvent.click(screen.getByTitle('Refresh'))
    await advance(0)
    expect(logCalls()).toHaveLength(2)
    // The poll fires while it is held, and sends nothing.
    await advance(200)
    expect(logCalls()).toHaveLength(2)

    release()
    await advance(0)
    expect(rows()).toHaveLength(7)
    // Nothing more until the next poll at 20 s: the poll was not queued to run again.
    await advance(9_000)
    expect(logCalls()).toHaveLength(2)
    expect(String(logCalls()[1][0])).toContain('after=6')
    // The next poll still runs.
    await advance(1_000)
    expect(logCalls()).toHaveLength(3)
    expect(String(logCalls()[2][0])).toContain('after=7')
  })
})
