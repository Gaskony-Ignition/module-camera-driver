/**
 * The Diagnostics log panel polls GET /logs/gateway. Without `after` the route answers the
 * newest entries, newest first; with `after`, the oldest entries above it, oldest first, and
 * hasMore when it hit `lines` (GatewayLogHandler, GatewayLogHandlerTest). The 4.0.0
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
// The gateway's log: ids 1..6, and the route as GatewayLogHandler answers it.
const firstLog = [entry(1, 'INFO'), entry(2, 'WARN'), entry(3, 'INFO'), entry(4, 'ERROR'), entry(5, 'INFO'), entry(6, 'WARN')]
let gatewayLog: LogEntry[] = []
let logCreated = '2026-12-26 03:43:04'
const answer = (url: string) => {
  const q = new URL(url, 'http://gw').searchParams
  const after = Number(q.get('after') || 0)
  const lines = Number(q.get('lines') || 100)
  const entries = after > 0
    ? gatewayLog.filter((e) => e.id > after).slice(0, lines)
    : gatewayLog.slice(-lines).reverse()
  return { ok: true, status: 200, json: async () => ({ success: true, entries, hasMore: entries.length >= lines, newestId: gatewayLog.length ? gatewayLog[gatewayLog.length - 1].id : 0, logCreated }) } as unknown as Response
}
const logCalls = () => vi.mocked(apiFetch).mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/logs/gateway'))
const msgs = () => rows().map((r) => r.querySelector('.diag-logs-entry__msg')!.textContent)
const rows = () => Array.from(document.querySelectorAll('.diag-logs-entry'))
const levels = () => Array.from(document.querySelectorAll('.diag-logs-entry__level')).map((n) => n.textContent)

describe('DiagnosticsView log panel', () => {
  beforeEach(() => {
    gatewayLog = [...firstLog]
    logCreated = '2026-12-26 03:43:04'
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
    expect(rows().map((r) => r.querySelector('.diag-logs-entry__msg')!.textContent)).toEqual(firstLog.map((e) => e.message))

    fireEvent.click(screen.getByRole('button', { name: 'WARN' }))
    await waitFor(() => expect(levels()).toEqual(['WARN', 'WARN']))
    fireEvent.click(screen.getByRole('button', { name: 'INFO' }))
    await waitFor(() => expect(levels()).toEqual(['INFO', 'INFO', 'INFO']))
    fireEvent.click(screen.getByRole('button', { name: 'ALL' }))
    await waitFor(() => expect(rows()).toHaveLength(6))
  })

  it('a burst of more than one page between polls is shown whole, oldest to newest, with no gap', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // 450 lines arrive before the next poll: more than the 200 the panel asks for at a time.
    for (let id = 7; id <= 456; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(rows()).toHaveLength(456))
    expect(msgs()).toEqual(gatewayLog.map((e) => e.message))
    expect(logCalls().slice(1)).toEqual([
      expect.stringContaining('after=6'), expect.stringContaining('after=206'), expect.stringContaining('after=406'),
    ])
  })

  it('after the gateway\'s log starts again (ids from 1), the panel shows the new log, once', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // The container is recreated: system_logs.idb is new and its ids begin at 1 again.
    gatewayLog = [entry(1, 'INFO'), entry(2, 'ERROR'), entry(3, 'INFO')].map((e) => ({ ...e, message: `new ${e.message}` }))
    logCreated = '2026-12-26 03:45:55'
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(['new INFO line 1', 'new ERROR line 2', 'new INFO line 3']))
    // And it polls on from the new log's top, repeating nothing.
    gatewayLog.push({ ...entry(4, 'WARN'), message: 'new WARN line 4' })
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(['new INFO line 1', 'new ERROR line 2', 'new INFO line 3', 'new WARN line 4']))
    expect(logCalls()[logCalls().length - 1]).toContain('after=3')
  })

  it('a new log that has grown past the cursor before the next poll is shown whole, once', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // The log is recreated and reaches id 9 before the poll: newestId is not below the cursor (6).
    gatewayLog = Array.from({ length: 9 }, (_, i) => ({ ...entry(i + 1, 'INFO'), message: `new line ${i + 1}` }))
    logCreated = '2026-12-26 03:45:55'
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(gatewayLog.map((e) => e.message)))
    // The same log on the next poll: no reset, it carries on after 9.
    gatewayLog.push({ ...entry(10, 'WARN'), message: 'new line 10' })
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(gatewayLog.map((e) => e.message)))
    expect(logCalls()[logCalls().length - 1]).toContain('after=9')
  })

  it('Refresh while paused fetches the log once and stays paused', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    fireEvent.click(screen.getByTitle('Pause live logs'))
    await screen.findByTitle('Resume live logs')
    gatewayLog.push(entry(7, 'ERROR'))
    const before = logCalls().length
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(rows()).toHaveLength(7))
    expect(logCalls()).toHaveLength(before + 1)
    expect(logCalls()[logCalls().length - 1]).toContain('after=6')
    expect(screen.getByTitle('Resume live logs')).toBeTruthy()
    expect(screen.getByText('Paused')).toBeTruthy()
  })
})
