/**
 * The CSRF session request behind gatewayWriteAuth / gatewayWriteHeaders: kept for the page only
 * when the session answered. One that timed out, failed or was answered with an error status is
 * reported unavailable and asked again by the next write (review r4 finding 1, r5 finding 1).
 * AbortSignal.timeout runs on Node's own timers, which fake timers do not reach: here it is an
 * AbortController aborted by the faked setTimeout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Answer = 'stall' | 503 | 'reject' | { csrfToken?: string }
let answers: Answer[] = []
const sessionStub = vi.fn((_url: string, init?: RequestInit): Promise<Response> => {
  const a = answers.shift() ?? { csrfToken: 'tok' }
  if (a === 'stall') {
    return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))
  }
  if (a === 'reject') return Promise.reject(new TypeError('Failed to fetch'))
  if (a === 503) return Promise.resolve({ ok: false, status: 503, json: async () => ({}) } as unknown as Response)
  return Promise.resolve({ ok: true, status: 200, json: async () => a } as unknown as Response)
})

const load = async () => import('./apiClient')

describe('apiClient CSRF session request', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const c = new AbortController()
      setTimeout(() => c.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return c.signal
    })
    vi.stubGlobal('fetch', sessionStub)
    sessionStub.mockClear()
    answers = []
    vi.resetModules()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('a token is kept for the page: two writes, one session request', async () => {
    const api = await load()
    expect(await api.gatewayWriteAuth()).toEqual({ headers: { 'X-CSRF-Token': 'tok' }, sessionUnavailable: false })
    expect(await api.gatewayWriteHeaders()).toEqual({ 'X-CSRF-Token': 'tok' })
    expect(sessionStub).toHaveBeenCalledTimes(1)
  })

  it('a session with no token to give (not signed in with a session) is kept too, and is not unavailable', async () => {
    answers = [{}]
    const api = await load()
    expect(await api.gatewayWriteAuth()).toEqual({ headers: {}, sessionUnavailable: false })
    expect(await api.gatewayWriteAuth()).toEqual({ headers: {}, sessionUnavailable: false })
    expect(sessionStub).toHaveBeenCalledTimes(1)
  })

  for (const [how, answer] of [['never answers (5 s timeout)', 'stall'], ['is answered 503', 503], ['fails on the network', 'reject']] as const) {
    it(`a session request that ${how} is unavailable and not kept: the next write asks again`, async () => {
      answers = [answer]
      const api = await load()
      const first = api.gatewayWriteAuth()
      await vi.advanceTimersByTimeAsync(answer === 'stall' ? 5_000 : 0)
      expect(await first).toEqual({ headers: {}, sessionUnavailable: true })
      expect(await api.gatewayWriteAuth()).toEqual({ headers: { 'X-CSRF-Token': 'tok' }, sessionUnavailable: false })
      expect(sessionStub).toHaveBeenCalledTimes(2)
    })
  }

  it('the session request carries the 5 s timeout', async () => {
    answers = ['stall']
    const api = await load()
    let done = false
    const first = api.gatewayWriteAuth().then((r) => { done = true; return r })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await first).toEqual({ headers: {}, sessionUnavailable: true })
  })
})
