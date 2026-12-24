import { describe, it, expect } from 'vitest'
import { isRunningStatus } from './deviceStatus'

describe('isRunningStatus', () => {
  it('counts Running and Running with a refused method', () => {
    expect(isRunningStatus('Running')).toBe(true)
    expect(isRunningStatus('Running, but: Snapshot: the camera rejected the user name or password at http://h/s.jpg; Snapshot not checked again until the device is saved')).toBe(true)
  })
  it('does not count anything else', () => {
    for (const s of ['Error: ONVIF: no answer', 'Discovering Services', 'Running late', '', undefined, null]) {
      expect(isRunningStatus(s)).toBe(false)
    }
  })
})
