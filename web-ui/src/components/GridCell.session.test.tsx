/**
 * A Live View cell while the gateway session has ended (App keeps the views under the sign-in
 * card, review r14 finding 3): its 30 s snapshot refresh asks nothing (it would be refused), its
 * stream is stopped, and both come back once the session is.
 */
import { render, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import GridCell from './GridCell'
import { resetSessionForTest, resumeSession, suspendSession, trackedForTest } from '../utils/session'
import type { Device } from '../types/device'

const engines: Array<{ start: ReturnType<typeof vi.fn>, stop: ReturnType<typeof vi.fn> }> = []
vi.mock('../utils/CameraStreamEngine', () => ({
  CameraStreamEngine: vi.fn().mockImplementation(function () {
    const instance = { start: vi.fn(), stop: vi.fn() }
    engines.push(instance)
    return instance
  }),
  transportLabel: () => '',
  describeTransportFallback: () => '',
}))

const cam: Device = { name: 'CamA', type: 'generic', status: 'Running', hasPTZ: false, profiles: [] }
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const cell = () => render(
  <GridCell cellIndex={0} devices={[cam]} selectedCamera="CamA" onCameraChange={() => {}} onEvent={() => {}} />,
)
const snapshotSrc = () => document.querySelector('img')?.getAttribute('src') ?? ''

describe('GridCell while the session has ended', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetSessionForTest()
    engines.length = 0
  })
  afterEach(() => {
    resetSessionForTest()
    vi.useRealTimers()
  })

  it('the 30 s snapshot refresh asks nothing while signed out, and again once the session is back', async () => {
    cell()
    await advance(0)
    const first = snapshotSrc()
    expect(first).toContain('/snapshot')
    suspendSession()
    await advance(30_000)
    expect(snapshotSrc()).toBe(first)
    await advance(30_000)
    expect(snapshotSrc()).toBe(first)
    resumeSession()
    await advance(30_000)
    expect(snapshotSrc()).not.toBe(first)
  })

  it('a playing stream is stopped while signed out and started again after', async () => {
    const { container } = cell()
    await advance(0)
    fireEvent.click(container.querySelector('button[aria-label="Play stream"]') as HTMLElement)
    expect(engines).toHaveLength(1)
    const engine = engines[0]
    expect(engine.start).toHaveBeenCalledTimes(1)
    suspendSession()
    expect(engine.stop).toHaveBeenCalledTimes(1)
    resumeSession()
    expect(engine.start).toHaveBeenCalledTimes(2)
  })

  it('a cell that goes while signed out (a view change, another camera) is not started again when the session is back', async () => {
    const view = cell()
    await advance(0)
    fireEvent.click(view.container.querySelector('button[aria-label="Play stream"]') as HTMLElement)
    const engine = engines[0]
    suspendSession()
    view.unmount()
    expect(trackedForTest()).toEqual({ running: 0, suspended: 0 })
    resumeSession()
    expect(engine.start).toHaveBeenCalledTimes(1)
  })
})
