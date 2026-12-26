/**
 * PtzPad sends each command as a POST with the session's CSRF token. A 403 can be a token from a
 * session that has ended (a gateway restart, a new sign-in) or one the session could not give:
 * the pad drops the token and sends the command once more with a fresh one, so the Stop on
 * release still reaches the camera (review r5 finding 2), but not once a newer command has gone
 * out, which a late retry would undo. That is checked once the token has come, just before each
 * request goes: a Stop pressed while a move waits for its token goes out alone (review r6).
 */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import PtzPad from './PtzPad'
import { apiFetch, gatewayWriteHeaders, resetCsrfToken } from '../utils/apiClient'

vi.mock('../utils/apiClient', () => ({
  apiFetch: vi.fn(),
  gatewayWriteHeaders: vi.fn(),
  resetCsrfToken: vi.fn(),
}))

// The token the session gives now: a new one after each reset, as after a new sign-in.
let token = 1
// While set, a token request waits for it (one session request, which every write waits on).
let tokenGate: Promise<void> | null = null
// Answers still to come, by command (move or stop), in order; then 200.
let answers: { move: Array<number | Promise<number>>, stop: Array<number | Promise<number>> } = { move: [], stop: [] }
const response = (status: number) => ({ ok: status < 300, status, text: async () => (status === 403 ? 'Missing or wrong X-CSRF-Token header' : '') }) as unknown as Response
const deferred = () => {
  let resolve!: (n: number) => void
  const promise = new Promise<number>((r) => { resolve = r })
  return { promise, resolve }
}

const holdTokens = () => {
  let release!: () => void
  tokenGate = new Promise<void>((r) => { release = r })
  return () => { tokenGate = null; release() }
}
const order = () => vi.mocked(apiFetch).mock.calls.map(([u]) => (String(u).includes('/ptz/stop') ? 'stop' : 'move'))
const posts = (op: 'move' | 'stop') => vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes(`/ptz/${op}`))
const tokenOf = (call: Parameters<typeof apiFetch>) => (call[1]?.headers as Record<string, string>)['X-CSRF-Token']
const toastText = () => document.getElementById('camera-driver-toast-container')?.textContent ?? ''
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })

describe('PtzPad', () => {
  beforeEach(() => {
    token = 1
    tokenGate = null
    answers = { move: [], stop: [] }
    document.getElementById('camera-driver-toast-container')?.remove()
    vi.mocked(resetCsrfToken).mockReset().mockImplementation(() => { token++ })
    vi.mocked(gatewayWriteHeaders).mockReset().mockImplementation(async () => {
      if (tokenGate) await tokenGate
      return { 'X-CSRF-Token': `t${token}` }
    })
    vi.mocked(apiFetch).mockReset().mockImplementation(async (url) => {
      const queue = String(url).includes('/ptz/stop') ? answers.stop : answers.move
      return response(await (queue.shift() ?? 200))
    })
  })

  it('a Stop on release refused for a stale token is sent again with a fresh token, once, and no failure is shown', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    answers.stop = [403]
    fireEvent.mouseUp(right)
    await waitFor(() => expect(posts('stop')).toHaveLength(2))
    await settle()
    expect(posts('stop').map(tokenOf)).toEqual(['t1', 't2'])
    expect(vi.mocked(resetCsrfToken)).toHaveBeenCalledTimes(1)
    expect(posts('move')).toHaveLength(1)
    expect(toastText()).toBe('')
  })

  it('a Stop refused with the fresh token as well is sent no more, and the 403 is shown', async () => {
    render(<PtzPad deviceName="Cam" />)
    answers.stop = [403, 403]
    fireEvent.click(screen.getByRole('button', { name: 'Stop PTZ movement' }))
    await waitFor(() => expect(toastText()).toContain('PTZ command failed (HTTP 403): Missing or wrong X-CSRF-Token header'))
    await settle()
    expect(posts('stop')).toHaveLength(2)
  })

  it('a move refused after the Stop that followed it is not sent again: the camera is not set moving after its Stop', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    fireEvent.mouseUp(right)
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    // The move's answer comes after the Stop went out: a 403.
    move.resolve(403)
    await settle()
    expect(posts('move')).toHaveLength(1)
    expect(posts('stop')).toHaveLength(1)
    expect(toastText()).toBe('')
  })

  it('a Stop released while a refused move waits for its fresh token goes out alone: the move is not sent again, the Stop is the last request', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    // The move is refused for a stale token; the session is slow to give the fresh one.
    const releaseTokens = holdTokens()
    move.resolve(403)
    await waitFor(() => expect(vi.mocked(resetCsrfToken)).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(2))
    // The Stop on release, while the move's retry waits for its token.
    fireEvent.mouseUp(right)
    await waitFor(() => expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(3))
    expect(posts('stop')).toHaveLength(0)
    releaseTokens()
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['move', 'stop'])
    expect(posts('stop').map(tokenOf)).toEqual(['t2'])
    expect(toastText()).toBe('')
  })

  it('a Stop released while a move waits for its first token goes out alone: the move is not sent at all', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    const releaseTokens = holdTokens()
    fireEvent.mouseDown(right)
    await waitFor(() => expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(1))
    fireEvent.mouseUp(right)
    await waitFor(() => expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(2))
    releaseTokens()
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['stop'])
  })
})
