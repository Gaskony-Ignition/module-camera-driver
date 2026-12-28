/**
 * PtzPad sends each command as a POST with the session's CSRF token. A 403 can be a token from a
 * session that has ended (a gateway restart, a new sign-in) or one the session could not give:
 * the pad drops the token and sends the command once more with a fresh one, so the Stop on
 * release still reaches the camera (review r5 finding 2), but not once a newer command has gone
 * out, which a late retry would undo. That is checked once the token has come, just before each
 * request goes: a Stop pressed while a move waits for its token goes out alone (review r6).
 * Commands go one at a time, each after the one before it has been answered; a hold also ends
 * on blur (the button's or the window's) and touchcancel; and a pad that goes while the camera
 * may be moving sends a Stop (review r7). A command may take longer than apiFetch's 5 s
 * before it is given up, as a slow camera's can at the gateway; and only the holding button's
 * release ends a hold (review r8).
 */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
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
    // As apiFetch: the request is given up after its timeout (5 s unless the caller gives one).
    vi.mocked(apiFetch).mockReset().mockImplementation((url, options) => new Promise<Response>((resolve, reject) => {
      const queue = String(url).includes('/ptz/stop') ? answers.stop : answers.move
      const answer = queue.shift() ?? 200
      const timer = setTimeout(() => reject(new DOMException('The operation timed out.', 'TimeoutError')), options?.timeout ?? 5000)
      Promise.resolve(answer).then((status) => { clearTimeout(timer); resolve(response(status)) })
    }))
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

  it('a move refused while its Stop waits is not sent again: the Stop goes out after the move\'s answer, and last', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    // The Stop on release waits for the move's answer, which is a 403.
    fireEvent.mouseUp(right)
    await settle()
    expect(posts('stop')).toHaveLength(0)
    move.resolve(403)
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['move', 'stop'])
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
    // The Stop on release, while the move's retry waits for its token: it waits its turn.
    fireEvent.mouseUp(right)
    await settle()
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
    // The Stop waits its turn behind the move.
    fireEvent.mouseUp(right)
    await settle()
    expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(1)
    releaseTokens()
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['stop'])
  })

  it('a Stop on a short tap is not sent before the move has been answered: the camera gets them in order', async () => {
    render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    fireEvent.mouseUp(right)
    await settle()
    expect(order()).toEqual(['move'])
    move.resolve(200)
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['move', 'stop'])
    expect(posts('stop').map(tokenOf)).toEqual(['t1'])
  })

  it('a pad that goes during a hold sends a Stop', async () => {
    const { unmount } = render(<PtzPad deviceName="Cam" />)
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Pan right' }))
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    unmount()
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    expect(order()).toEqual(['move', 'stop'])
  })

  it('a pad that goes while a move waits for its token sends only a Stop: the move is dropped', async () => {
    const { unmount } = render(<PtzPad deviceName="Cam" />)
    const releaseTokens = holdTokens()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Tilt up' }), { key: 'Enter' })
    await waitFor(() => expect(vi.mocked(gatewayWriteHeaders)).toHaveBeenCalledTimes(1))
    unmount()
    releaseTokens()
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    await settle()
    expect(order()).toEqual(['stop'])
  })

  it('a pad that goes after its Stop, or that never moved the camera, sends nothing more', async () => {
    const first = render(<PtzPad deviceName="Cam" />)
    first.unmount()
    await settle()
    expect(order()).toEqual([])
    const second = render(<PtzPad deviceName="Cam" />)
    const right = screen.getByRole('button', { name: 'Pan right' })
    fireEvent.mouseDown(right)
    await waitFor(() => expect(posts('move')).toHaveLength(1))
    fireEvent.mouseUp(right)
    await waitFor(() => expect(posts('stop')).toHaveLength(1))
    second.unmount()
    await settle()
    expect(order()).toEqual(['move', 'stop'])
  })

  describe('a hold that loses its release', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

    for (const [how, start, end] of [
      ['an Enter hold whose button loses focus (Tab, a click elsewhere)', (b: HTMLElement) => fireEvent.keyDown(b, { key: 'Enter' }), (b: HTMLElement) => fireEvent.blur(b)],
      ['a Space hold when the window loses focus (Alt-Tab)', (b: HTMLElement) => fireEvent.keyDown(b, { key: ' ' }), () => fireEvent.blur(window)],
      ['a mouse hold when the window loses focus', (b: HTMLElement) => fireEvent.mouseDown(b), () => fireEvent.blur(window)],
      ['a touch hold that is cancelled (a scroll gesture, a system dialog)', (b: HTMLElement) => fireEvent.touchStart(b), (b: HTMLElement) => fireEvent.touchCancel(b)],
    ] as const) {
      it(`${how} ends: a Stop, and the 2 s repeat stops`, async () => {
        render(<PtzPad deviceName="Cam" />)
        const right = screen.getByRole('button', { name: 'Pan right' })
        start(right)
        await advance(0)
        await advance(2_000)
        expect(order()).toEqual(['move', 'move'])
        end(right)
        await advance(0)
        expect(order()).toEqual(['move', 'move', 'stop'])
        await advance(6_000)
        expect(order()).toEqual(['move', 'move', 'stop'])
      })
    }

    it('a slow camera: a move answered after 8 s is waited for, not given up at 5 s; the Stop goes after it, and nothing is reported failed', async () => {
      render(<PtzPad deviceName="Cam" />)
      const right = screen.getByRole('button', { name: 'Pan right' })
      const move = deferred()
      answers.move = [move.promise]
      fireEvent.mouseDown(right)
      await advance(100)
      fireEvent.mouseUp(right)
      await advance(7_800)
      expect(order()).toEqual(['move'])
      move.resolve(200)
      await advance(0)
      expect(order()).toEqual(['move', 'stop'])
      expect(toastText()).toBe('')
    })

    it('two fingers: lifting the first does not end the hold of the second; lifting the second does', async () => {
      render(<PtzPad deviceName="Cam" />)
      const right = screen.getByRole('button', { name: 'Pan right' })
      const up = screen.getByRole('button', { name: 'Tilt up' })
      fireEvent.touchStart(right)
      await advance(0)
      fireEvent.touchStart(up)
      await advance(0)
      fireEvent.touchEnd(right)
      await advance(0)
      expect(order()).toEqual(['move', 'move'])
      // Tilt up's hold runs on: its 2 s repeat.
      await advance(2_000)
      expect(order()).toEqual(['move', 'move', 'move'])
      expect(String(posts('move')[2][0])).toContain('pan=0&tilt=0.5')
      fireEvent.touchEnd(up)
      await advance(0)
      expect(order()).toEqual(['move', 'move', 'move', 'stop'])
    })

    it('another button\'s mouseup, mouseleave, blur, keyup or touchcancel does not end a hold; a window blur ends any', async () => {
      render(<PtzPad deviceName="Cam" />)
      const right = screen.getByRole('button', { name: 'Pan right' })
      const up = screen.getByRole('button', { name: 'Tilt up' })
      fireEvent.keyDown(right, { key: 'Enter' })
      await advance(0)
      fireEvent.mouseUp(up)
      fireEvent.mouseLeave(up)
      fireEvent.blur(up)
      fireEvent.keyUp(up, { key: 'Enter' })
      fireEvent.touchCancel(up)
      await advance(0)
      expect(order()).toEqual(['move'])
      await advance(2_000)
      expect(order()).toEqual(['move', 'move'])
      fireEvent.blur(window)
      await advance(0)
      expect(order()).toEqual(['move', 'move', 'stop'])
    })

    it('a new camera during a hold stops the camera that was held; nothing goes to the new one', async () => {
      const view = render(<PtzPad deviceName="CamA" />)
      fireEvent.mouseDown(screen.getByRole('button', { name: 'Pan right' }))
      await advance(2_000)
      view.rerender(<PtzPad deviceName="CamB" />)
      await advance(0)
      expect(vi.mocked(apiFetch).mock.calls.map(([u]) => String(u).replace(/\?.*device=(\w+).*/, ' $1'))).toEqual([
        '/data/camera-driver/ptz/move CamA', '/data/camera-driver/ptz/move CamA', '/data/camera-driver/ptz/stop CamA',
      ])
      await advance(4_000)
      view.unmount()
      await advance(0)
      expect(order()).toEqual(['move', 'move', 'stop'])
    })

    it('a blur with no hold sends nothing', async () => {
      render(<PtzPad deviceName="Cam" />)
      const right = screen.getByRole('button', { name: 'Pan right' })
      fireEvent.blur(right)
      fireEvent.blur(window)
      fireEvent.touchCancel(right)
      await advance(3_000)
      expect(order()).toEqual([])
    })
  })
})
