/**
 * The Cameras view's inline stream while the gateway session has ended (App keeps the views under
 * the sign-in card, review r14 finding 3, r15 finding 2): its engine is stopped and started again
 * with the session, and one whose stream was closed while signed out is not started again.
 */
import { render } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import InlineStream from './InlineStream'
import { resetSessionForTest, resumeSession, suspendSession, trackedForTest } from '../utils/session'

const engines: Array<{ start: ReturnType<typeof vi.fn>, stop: ReturnType<typeof vi.fn> }> = []
vi.mock('../utils/CameraStreamEngine', () => ({
  CameraStreamEngine: vi.fn().mockImplementation(function () {
    const instance = { start: vi.fn(), stop: vi.fn() }
    engines.push(instance)
    return instance
  }),
  transportLabel: () => '',
}))

const stream = () => render(
  <InlineStream device="CamA" profileUri="/data/camera-driver/stream?device=CamA&profile=p1" snapshotUri="" onClose={() => {}} hasPTZ={false} />,
)

describe('InlineStream while the session has ended', () => {
  beforeEach(() => {
    resetSessionForTest()
    engines.length = 0
  })
  afterEach(() => { resetSessionForTest() })

  it('its engine is stopped while signed out and started again after', () => {
    stream()
    expect(engines).toHaveLength(1)
    const engine = engines[0]
    expect(engine.start).toHaveBeenCalledTimes(1)
    suspendSession()
    expect(engine.stop).toHaveBeenCalledTimes(1)
    resumeSession()
    expect(engine.start).toHaveBeenCalledTimes(2)
  })

  it('closed while signed out: not started again when the session is back', () => {
    const view = stream()
    const engine = engines[0]
    suspendSession()
    view.unmount()
    expect(trackedForTest()).toEqual({ running: 0, suspended: 0 })
    resumeSession()
    expect(engine.start).toHaveBeenCalledTimes(1)
  })
})
