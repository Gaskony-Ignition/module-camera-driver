/**
 * The Perspective Camera Viewer's PTZ pad (PtzControls). It shares usePtzHold with the Connection
 * Browser's PtzPad (PtzPad.test.tsx has the full set); these are the same behaviours on this pad,
 * which before had none of them (review r9 finding 4): one command at a time with a timeout above
 * the gateway's bound, a hold ended only by its own button (and on blur, touchcancel and a window
 * blur), and a Stop when the pad goes during a hold. Requests carry the component's camera token.
 */
import { render, screen, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PtzControls } from './CameraViewer'
import { TokenHolder } from '../cameraAuth'
import { apiFetch } from '../../utils/apiClient'

vi.mock('../../utils/apiClient', () => ({
  apiFetch: vi.fn(),
}))

// Answers still to come, by command, in order; then 200.
let answers: { move: Array<number | Promise<number>>, stop: Array<number | Promise<number>> } = { move: [], stop: [] }
const response = (status: number) => ({ ok: status < 300, status, text: async () => (status >= 300 ? 'camera refused' : '') }) as unknown as Response
const deferred = () => {
  let resolve!: (n: number) => void
  const promise = new Promise<number>((r) => { resolve = r })
  return { promise, resolve }
}
const order = () => vi.mocked(apiFetch).mock.calls.map(([u]) => (String(u).includes('/ptz/stop') ? 'stop' : 'move'))
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

const holder = new TokenHolder()
holder.set({ token: 'cam-token', error: null })
let errors: string[] = []
const pad = () => render(<PtzControls deviceName="Cam" holder={holder} onError={(m) => errors.push(m)} />)

describe('Perspective PTZ pad', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    answers = { move: [], stop: [] }
    errors = []
    // As apiFetch: the request is given up after its timeout (5 s unless the caller gives one).
    vi.mocked(apiFetch).mockReset().mockImplementation((url, options) => new Promise<Response>((resolve, reject) => {
      const queue = String(url).includes('/ptz/stop') ? answers.stop : answers.move
      const answer = queue.shift() ?? 200
      const timer = setTimeout(() => reject(new DOMException('The operation timed out.', 'TimeoutError')), options?.timeout ?? 5000)
      Promise.resolve(answer).then((status) => { clearTimeout(timer); resolve(response(status)) })
    }))
  })
  afterEach(() => { vi.useRealTimers() })

  it('a hold sends the move with the camera token and repeats it; release sends one Stop', async () => {
    pad()
    const right = screen.getByRole('button', { name: 'Pan right' })
    fireEvent.mouseDown(right)
    await advance(2_000)
    fireEvent.mouseUp(right)
    await advance(0)
    expect(order()).toEqual(['move', 'move', 'stop'])
    const [url, init] = vi.mocked(apiFetch).mock.calls[0]
    expect(String(url)).toContain('/ptz/move?device=Cam&pan=0.5&tilt=0&zoom=0')
    expect(init?.headers).toEqual({ 'X-Camera-Token': 'cam-token' })
    expect(init?.credentials).toBe('include')
  })

  it('a short tap: the Stop is not sent before the move has been answered', async () => {
    pad()
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await advance(0)
    fireEvent.mouseUp(right)
    await advance(100)
    expect(order()).toEqual(['move'])
    move.resolve(200)
    await advance(0)
    expect(order()).toEqual(['move', 'stop'])
  })

  it('a slow camera: a move answered after 8 s is waited for, not given up at 5 s; the Stop goes after it, and nothing is reported', async () => {
    pad()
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
    expect(errors).toEqual([])
  })

  it('a held button on a slow camera: the repeats queued behind the move are dropped, and the Stop is the next command sent', async () => {
    pad()
    const right = screen.getByRole('button', { name: 'Pan right' })
    const move = deferred()
    answers.move = [move.promise]
    fireEvent.mouseDown(right)
    await advance(6_100)
    fireEvent.mouseUp(right)
    await advance(0)
    expect(order()).toEqual(['move'])
    move.resolve(200)
    await advance(0)
    expect(order()).toEqual(['move', 'stop'])
  })

  for (const [how, start, end] of [
    ['an Enter hold whose button loses focus (Tab)', (b: HTMLElement) => fireEvent.keyDown(b, { key: 'Enter' }), (b: HTMLElement) => fireEvent.blur(b)],
    ['a mouse hold when the window loses focus (Alt-Tab)', (b: HTMLElement) => fireEvent.mouseDown(b), () => fireEvent.blur(window)],
    ['a touch hold that is cancelled', (b: HTMLElement) => fireEvent.touchStart(b), (b: HTMLElement) => fireEvent.touchCancel(b)],
  ] as const) {
    it(`${how} ends: a Stop, and the 2 s repeat stops`, async () => {
      pad()
      const right = screen.getByRole('button', { name: 'Pan right' })
      start(right)
      await advance(2_000)
      expect(order()).toEqual(['move', 'move'])
      end(right)
      await advance(0)
      expect(order()).toEqual(['move', 'move', 'stop'])
      await advance(6_000)
      expect(order()).toEqual(['move', 'move', 'stop'])
    })
  }

  it('two fingers: lifting the first does not end the second\'s hold; lifting the second does', async () => {
    pad()
    const right = screen.getByRole('button', { name: 'Pan right' })
    const up = screen.getByRole('button', { name: 'Tilt up' })
    fireEvent.touchStart(right)
    await advance(0)
    fireEvent.touchStart(up)
    await advance(0)
    fireEvent.touchEnd(right)
    await advance(2_000)
    expect(order()).toEqual(['move', 'move', 'move'])
    expect(String(vi.mocked(apiFetch).mock.calls[2][0])).toContain('pan=0&tilt=0.5')
    fireEvent.touchEnd(up)
    await advance(0)
    expect(order()).toEqual(['move', 'move', 'move', 'stop'])
  })

  it('the pad going during a hold sends a Stop; one that never moved sends nothing', async () => {
    const idle = pad()
    idle.unmount()
    await advance(0)
    expect(order()).toEqual([])
    const { unmount } = pad()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pan right' }), { key: 'Enter' })
    await advance(0)
    unmount()
    await advance(0)
    expect(order()).toEqual(['move', 'stop'])
    await advance(6_000)
    expect(order()).toEqual(['move', 'stop'])
  })

  it('a refused command is shown, once, and not sent again', async () => {
    pad()
    answers.stop = [500]
    fireEvent.click(screen.getByRole('button', { name: 'Stop PTZ movement' }))
    await advance(0)
    expect(errors).toEqual(['PTZ failed (HTTP 500): camera refused'])
    expect(order()).toEqual(['stop'])
  })

  it('a new camera during a hold stops the camera that was held, with its token; nothing goes to the new one', async () => {
    const view = render(<PtzControls deviceName="CamA" holder={holder} onError={(m) => errors.push(m)} />)
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Pan right' }))
    await advance(2_000)
    // A binding or a script switches the viewer to another camera; its token comes later.
    view.rerender(<PtzControls deviceName="CamB" holder={holder} onError={(m) => errors.push(m)} />)
    holder.set({ token: 'cam-b-token', error: null })
    await advance(0)
    const calls = vi.mocked(apiFetch).mock.calls
    expect(calls.map(([u]) => String(u).replace(/\?.*device=(\w+).*/, ' $1'))).toEqual([
      '/data/camera-driver/ptz/move CamA', '/data/camera-driver/ptz/move CamA', '/data/camera-driver/ptz/stop CamA',
    ])
    expect(calls[2][1]?.headers).toEqual({ 'X-Camera-Token': 'cam-token' })
    // The hold ended: no repeat, and the pad going later sends nothing more.
    await advance(4_000)
    view.unmount()
    await advance(0)
    expect(calls).toHaveLength(3)
    holder.set({ token: 'cam-token', error: null })
  })

  it('a new camera while the held camera\'s move is still unanswered: the Stop waits for that answer and still carries the held camera\'s token', async () => {
    const move = deferred()
    answers.move = [move.promise]
    const view = render(<PtzControls deviceName="CamA" holder={holder} onError={(m) => errors.push(m)} />)
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Pan right' }))
    await advance(0)
    view.rerender(<PtzControls deviceName="CamB" holder={holder} onError={(m) => errors.push(m)} />)
    // The gateway revokes CamA's token and gives one for CamB only, before the move is answered.
    holder.set({ token: 'cam-b-token', error: null })
    await advance(500)
    expect(order()).toEqual(['move'])
    move.resolve(200)
    await advance(0)
    const calls = vi.mocked(apiFetch).mock.calls
    expect(calls.map(([u]) => String(u).replace(/\?.*device=(\w+).*/, ' $1'))).toEqual([
      '/data/camera-driver/ptz/move CamA', '/data/camera-driver/ptz/stop CamA',
    ])
    expect(calls[1][1]?.headers).toEqual({ 'X-Camera-Token': 'cam-token' })
    view.unmount()
    holder.set({ token: 'cam-token', error: null })
  })
})
