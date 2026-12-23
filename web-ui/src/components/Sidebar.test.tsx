import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import Sidebar from './Sidebar'

// WCAG 2.5.3 (Label in Name): a control's accessible name contains its visible text, so a
// voice-control user can say what they see. The release accessibility gate (axe
// label-content-name-mismatch) caught the Dedicated Page button breaking this.
describe('Sidebar', () => {
  it('every button with visible text has an accessible name that starts with that text', () => {
    const { container } = render(<Sidebar activeView="dashboard" onViewChange={() => {}} moduleVersion="4.0.0" />)
    const buttons = Array.from(container.querySelectorAll('button'))
    const labelled = buttons.filter((b) => b.getAttribute('aria-label') && (b.textContent || '').trim())
    expect(labelled.length).toBeGreaterThan(0)
    for (const b of labelled) {
      const visible = (b.textContent || '').replace(/\s+/g, ' ').trim()
      expect(b.getAttribute('aria-label')!.toLowerCase().startsWith(visible.toLowerCase()), `${b.getAttribute('aria-label')} / ${visible}`).toBe(true)
    }
    const dedicated = container.querySelector('.nav-sidebar-dedicated-btn')!
    expect(dedicated.getAttribute('aria-label')).toMatch(/^Dedicated Page/)
  })
})
