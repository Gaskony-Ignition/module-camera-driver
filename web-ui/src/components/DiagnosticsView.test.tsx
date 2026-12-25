/**
 * The Diagnostics log panel polls GET /logs/gateway, which answers newest first. The 4.0.0
 * release run on Ignition 2027 caught the level filter leaving other levels' rows on screen:
 * the panel took the batch's last (oldest) id as its `after` cursor, so each poll fetched again
 * the rows it already held, the panel repeated them under one React key, and filtering left
 * the repeated rows behind. These tests feed the panel the route's real answer shape.
 */
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import DiagnosticsView from './DiagnosticsView'
import { apiFetch } from '../utils/apiClient'
import type { LogEntry } from '../types/device'

vi.mock('../utils/apiClient', () => ({
  apiGet: vi.fn().mockRejectedValue(new Error('not under test')),
  apiFetch: vi.fn(),
  gatewayWriteHeaders: vi.fn().mockResolvedValue({}),
  resetCsrfToken: vi.fn(),
}))

const entry = (id: number, level: LogEntry['level']): LogEntry => ({
  id, timestampMs: 1_700_000_000_000 + id, level, logger: 'com.gaskony.camera.gateway.device.CameraDevice',
  source: 'CameraDevice', message: `${level} line ${id}`,
})
// The gateway's log: ids 1..6, and the route as GatewayLogHandler answers it (event_id > after, newest first).
const gatewayLog = [entry(1, 'INFO'), entry(2, 'WARN'), entry(3, 'INFO'), entry(4, 'ERROR'), entry(5, 'INFO'), entry(6, 'WARN')]
const answer = (url: string) => {
  const after = Number(new URL(url, 'http://gw').searchParams.get('after') || 0)
  const entries = gatewayLog.filter((e) => e.id > after).reverse()
  return { ok: true, status: 200, json: async () => ({ success: true, entries }) } as unknown as Response
}
const rows = () => Array.from(document.querySelectorAll('.diag-logs-entry'))
const levels = () => Array.from(document.querySelectorAll('.diag-logs-entry__level')).map((n) => n.textContent)

describe('DiagnosticsView log panel', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset()
    vi.mocked(apiFetch).mockImplementation(async (url: string) => answer(url))
  })

  it('a later poll asks only for newer entries and repeats none; the level filter then shows that level only', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // A second poll (Refresh runs the same fetch the 10 s timer does).
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('/logs/gateway'))).toHaveLength(2))
    const second = String(vi.mocked(apiFetch).mock.calls.filter(([u]) => String(u).includes('/logs/gateway'))[1][0])
    expect(second).toContain('after=6')
    await new Promise((r) => setTimeout(r, 50))
    expect(rows()).toHaveLength(6)
    // Oldest first, as the panel scrolls to the newest at the bottom.
    expect(rows().map((r) => r.querySelector('.diag-logs-entry__msg')!.textContent)).toEqual(gatewayLog.map((e) => e.message))

    fireEvent.click(screen.getByRole('button', { name: 'WARN' }))
    await waitFor(() => expect(levels()).toEqual(['WARN', 'WARN']))
    fireEvent.click(screen.getByRole('button', { name: 'INFO' }))
    await waitFor(() => expect(levels()).toEqual(['INFO', 'INFO', 'INFO']))
    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    await waitFor(() => expect(rows()).toHaveLength(6))
  })
})
