/**
 * The Diagnostics log panel polls GET /logs/gateway. Without `after` the route answers the
 * newest entries, newest first; with `after`, the oldest entries above it, oldest first, and
 * hasMore when it hit `lines` (GatewayLogHandler, GatewayLogHandlerTest). The 4.0.0
 * release run on Ignition 2027 caught the level filter leaving other levels' rows on screen:
 * the panel took the batch's last (oldest) id as its `after` cursor, so each poll fetched again
 * the rows it already held, the panel repeated them under one React key, and filtering left
 * the repeated rows behind. These tests feed the panel the route's real answer shape.
 */
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import DiagnosticsView from './DiagnosticsView'
import { apiFetch, gatewayWriteAuth, resetCsrfToken } from '../utils/apiClient'
import type { LogEntry } from '../types/device'

vi.mock('../utils/apiClient', () => ({
  apiGet: vi.fn().mockRejectedValue(new Error('not under test')),
  apiFetch: vi.fn(),
  gatewayWriteAuth: vi.fn().mockResolvedValue({ headers: {}, sessionUnavailable: false }),
  resetCsrfToken: vi.fn(),
}))

const entry = (id: number, level: LogEntry['level']): LogEntry => ({
  id, timestampMs: 1_700_000_000_000 + id, level, logger: 'com.gaskony.camera.gateway.device.CameraDevice',
  source: 'CameraDevice', message: `${level} line ${id}`,
})
// The gateway's log: ids 1..6, and the route as GatewayLogHandler answers it.
const firstLog = [entry(1, 'INFO'), entry(2, 'WARN'), entry(3, 'INFO'), entry(4, 'ERROR'), entry(5, 'INFO'), entry(6, 'WARN')]
let gatewayLog: LogEntry[] = []
let logCreated: string | undefined = '2026-12-26 03:43:04'
// 403s still to come: the gateway refusing a CSRF token (stale, or no Write permission).
let refusals = 0
const answer = (url: string) => {
  if (refusals > 0) {
    refusals--
    return { ok: false, status: 403, json: async () => ({}) } as unknown as Response
  }
  const q = new URL(url, 'http://gw').searchParams
  const after = Number(q.get('after') || 0)
  const lines = Number(q.get('lines') || 100)
  const entries = after > 0
    ? gatewayLog.filter((e) => e.id > after).slice(0, lines)
    : gatewayLog.slice(-lines).reverse()
  return { ok: true, status: 200, json: async () => ({ success: true, entries, hasMore: entries.length >= lines, newestId: gatewayLog.length ? gatewayLog[gatewayLog.length - 1].id : 0, ...(logCreated === undefined ? {} : { logCreated }) }) } as unknown as Response
}
// A request the test holds: `hold(match)` makes the next log request whose URL matches wait until
// the returned release() is called, and answers it from the gateway's log as it is then.
let held: { match: (url: string) => boolean, gate: Promise<void> } | null = null
const hold = (match: (url: string) => boolean) => {
  let release!: () => void
  held = { match, gate: new Promise<void>((r) => { release = r }) }
  return () => release()
}
// Runs `change` just before the gateway answers the next log request whose URL matches.
let onRequest: { match: (url: string) => boolean, change: () => void } | null = null
const fetchMock = async (url: string) => {
  if (held && held.match(url)) {
    const { gate } = held
    held = null
    await gate
  }
  if (onRequest && onRequest.match(url)) {
    const { change } = onRequest
    onRequest = null
    change()
  }
  return answer(url)
}
const logCalls = () => vi.mocked(apiFetch).mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/logs/gateway'))
const msgs = () => rows().map((r) => r.querySelector('.diag-logs-entry__msg')!.textContent)
const rows = () => Array.from(document.querySelectorAll('.diag-logs-entry'))
const gap = () => document.querySelector('.diag-logs-body [role="separator"]')
// The message of the row just after the gap marker.
const afterGap = () => gap()?.nextElementSibling?.querySelector('.diag-logs-entry__msg')?.textContent
const levels = () => Array.from(document.querySelectorAll('.diag-logs-entry__level')).map((n) => n.textContent)

describe('DiagnosticsView log panel', () => {
  beforeEach(() => {
    gatewayLog = [...firstLog]
    logCreated = '2026-12-26 03:43:04'
    refusals = 0
    vi.mocked(resetCsrfToken).mockClear()
    vi.mocked(gatewayWriteAuth).mockClear()
    vi.mocked(apiFetch).mockReset()
    held = null
    onRequest = null
    vi.mocked(apiFetch).mockImplementation(fetchMock)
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

  it('a burst of more than one page but no more than the panel holds is shown whole, in two requests, with no gap', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // 450 lines arrive before the next poll: more than the 200 the panel asks for at a time.
    for (let id = 7; id <= 456; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(rows()).toHaveLength(456))
    expect(msgs()).toEqual(gatewayLog.map((e) => e.message))
    // The oldest page above the cursor, then the newest 300 (no cursor), which reach into the
    // first page: one refresh, two requests.
    expect(logCalls().slice(1)).toEqual([
      expect.stringMatching(/lines=200.*after=6$/), expect.not.stringContaining('after='),
    ])
    expect(logCalls()[2]).toContain('lines=300')
    expect(gap()).toBeNull()
  })

  it('a backlog of exactly what the panel holds (500) comes whole, with no gap', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 506; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('INFO line 506'))
    expect(msgs()).toEqual(gatewayLog.slice(-500).map((e) => e.message))
    expect(gap()).toBeNull()
    // The two pages only meet (206, 207): the line after the first page settles it.
    expect(logCalls().slice(1)).toEqual([
      expect.stringContaining('after=6'), expect.stringMatching(/lines=300&moduleOnly=true$/), expect.stringMatching(/lines=1&.*after=206$/),
    ])
  })

  it('a backlog of one more than the panel holds (501): the gap marker where the one line was skipped', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 507; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('INFO line 507'))
    // Line 207 is the one skipped.
    expect(afterGap()).toBe('INFO line 208')
    expect(msgs()).not.toContain('INFO line 207')
  })

  it('a backlog bigger than the panel holds: the newest lines at once, after a gap marker, and polling carries on from the newest', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    // 1994 lines before the next poll (a reconnect storm across many cameras).
    for (let id = 7; id <= 2000; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    // The newest line is on screen after this one refresh, not 600 lines a refresh later.
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('INFO line 2000'))
    // The page above the cursor, the newest 300, and the one-line probe that finds the gap.
    expect(logCalls()).toHaveLength(4)
    // The first page above the cursor, the marker, then the newest 300: 500 rows.
    expect(msgs()).toEqual([...gatewayLog.slice(6, 206), ...gatewayLog.slice(-300)].map((e) => e.message))
    expect(gap()).not.toBeNull()
    expect(gap()!.textContent).toContain('Lines skipped')
    expect(afterGap()).toBe('INFO line 1701')
    expect(gap()!.previousElementSibling?.querySelector('.diag-logs-entry__msg')?.textContent).toBe('INFO line 206')
    // The next refresh asks after the newest id, and the marker stays where the lines were skipped.
    gatewayLog.push(entry(2001, 'WARN'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('WARN line 2001'))
    expect(logCalls()[logCalls().length - 1]).toContain('after=2000')
    expect(afterGap()).toBe('INFO line 1701')
  })

  // A gap marker after line 206, with the newest 300 (1701..2000) below it.
  const toGap = async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 2000; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(afterGap()).toBe('INFO line 1701'))
  }

  it('the log starts again after a gap: the marker goes with the old log and does not come back on the new one', async () => {
    await toGap()
    // A new log that is past the old gap id (1701) by the next refresh.
    gatewayLog = Array.from({ length: 1800 }, (_, i) => ({ ...entry(i + 1, 'INFO'), message: `new line ${i + 1}` }))
    logCreated = '2026-12-26 03:45:55'
    fireEvent.click(screen.getByTitle('Refresh'))
    // The reset, then the new log's newest 200 (1601..1800) from no cursor.
    await waitFor(() => expect(msgs()).toEqual(gatewayLog.slice(-200).map((e) => e.message)))
    expect(gap()).toBeNull()
  })

  it('500 more lines after a gap: the marker goes once the lines before it have scrolled out', async () => {
    await toGap()
    for (let id = 2001; id <= 2500; id++) gatewayLog.push(entry(id, 'INFO'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('INFO line 2500'))
    // 2001..2500 meet (the probe finds 2201): the panel holds them only, all after the old gap.
    expect(msgs()).toEqual(gatewayLog.slice(-500).map((e) => e.message))
    expect(gap()).toBeNull()
  })

  it('the log starts again between the first page and the newest lines: none of the new log is mixed in, and the next refresh shows it', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 2000; id++) gatewayLog.push(entry(id, 'INFO'))
    const newLog = Array.from({ length: 400 }, (_, i) => ({ ...entry(i + 1, 'WARN'), message: `new line ${i + 1}` }))
    // Just before the gateway answers the request for the newest lines.
    onRequest = { match: (u) => !u.includes('after='), change: () => { gatewayLog = newLog; logCreated = '2026-12-26 03:45:55' } }
    const before = logCalls().length
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(logCalls()).toHaveLength(before + 2))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    // Only the old log's first page above the cursor; no probe.
    expect(logCalls()).toHaveLength(before + 2)
    expect(msgs()).toEqual(firstLog.concat(Array.from({ length: 200 }, (_, i) => entry(i + 7, 'INFO'))).map((e) => e.message))
    expect(gap()).toBeNull()
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(newLog.slice(-200).map((e) => e.message)))
    expect(gap()).toBeNull()
  })

  it('the log starts again between the newest lines and the probe: no marker from the new log, and the next refresh shows it', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 2000; id++) gatewayLog.push(entry(id, 'INFO'))
    const newLog = Array.from({ length: 300 }, (_, i) => ({ ...entry(i + 1, 'WARN'), message: `new line ${i + 1}` }))
    // Just before the gateway answers the one-line probe after the first page.
    onRequest = { match: (u) => /lines=1&.*after=206$/.test(u), change: () => { gatewayLog = newLog; logCreated = '2026-12-26 03:45:55' } }
    const before = logCalls().length
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(logCalls()).toHaveLength(before + 3))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    // The old log's first page only: the newest lines are not held on an answer from another log.
    expect(msgs()).toEqual(firstLog.concat(Array.from({ length: 200 }, (_, i) => entry(i + 7, 'INFO'))).map((e) => e.message))
    expect(gap()).toBeNull()
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(msgs()).toEqual(newLog.slice(-200).map((e) => e.message)))
    expect(gap()).toBeNull()
  })

  it('a Refresh while a refresh is in flight waits for it: one request per cursor, and the gap marker where the lines were skipped', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    for (let id = 7; id <= 2000; id++) gatewayLog.push(entry(id, 'INFO'))
    const before = logCalls().length
    // The first refresh's page is held; a second Refresh comes while it is in flight.
    const release = hold((u) => u.includes('after=6'))
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(logCalls()).toHaveLength(before + 1))
    fireEvent.click(screen.getByTitle('Refresh'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    // 100 more lines arrive before the first refresh's page is answered.
    for (let id = 2001; id <= 2100; id++) gatewayLog.push(entry(id, 'INFO'))
    release()
    await waitFor(() => expect(msgs()[msgs().length - 1]).toBe('INFO line 2100'))
    // The second refresh starts after the first ends, from its cursor, and finds nothing more.
    await waitFor(() => expect(logCalls()).toHaveLength(before + 4))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(logCalls().slice(before)).toEqual([
      expect.stringContaining('after=6'), expect.stringMatching(/lines=300&moduleOnly=true$/),
      expect.stringMatching(/lines=1&.*after=206$/), expect.stringContaining('after=2100'),
    ])
    // The page above the old cursor, the marker, then the newest 300, unbroken.
    expect(msgs()).toEqual([...gatewayLog.slice(6, 206), ...gatewayLog.slice(-300)].map((e) => e.message))
    expect(document.querySelectorAll('.diag-logs-body [role="separator"]')).toHaveLength(1)
    expect(gap()!.previousElementSibling?.querySelector('.diag-logs-entry__msg')?.textContent).toBe('INFO line 206')
    expect(afterGap()).toBe('INFO line 1801')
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

  for (const [how, created] of [['missing', undefined], ['unchanged', '2026-12-26 03:43:04']] as const) {
    it(`the log starts again (ids from 1) with logCreated ${how}: newestId below the cursor alone resets the panel`, async () => {
      logCreated = created
      render(<DiagnosticsView />)
      await waitFor(() => expect(rows()).toHaveLength(6))
      gatewayLog = [entry(1, 'INFO'), entry(2, 'ERROR')].map((e) => ({ ...e, message: `new ${e.message}` }))
      fireEvent.click(screen.getByTitle('Refresh'))
      await waitFor(() => expect(msgs()).toEqual(['new INFO line 1', 'new ERROR line 2']))
      expect(logCalls().slice(1)).toEqual([expect.stringContaining('after=6'), expect.not.stringContaining('after=')])
    })
  }

  it('a 403 from a stale CSRF token: a fresh token, the page asked for once more, and no permission note', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    gatewayLog.push(entry(7, 'ERROR'))
    const before = logCalls().length
    const tokens = vi.mocked(gatewayWriteAuth).mock.calls.length
    refusals = 1
    // The retry's answer waits until the panel has been looked at between the 403 and it.
    const release = hold((u) => u.includes('after=6') && refusals === 0)
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(logCalls()).toHaveLength(before + 2))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    // No permission note after the 403, not even until the retry is answered.
    expect(screen.queryByRole('status')).toBeNull()
    release()
    await waitFor(() => expect(rows()).toHaveLength(7))
    expect(logCalls().slice(before)).toEqual([expect.stringContaining('after=6'), expect.stringContaining('after=6')])
    expect(vi.mocked(resetCsrfToken)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(gatewayWriteAuth).mock.calls.length).toBe(tokens + 2)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('a 403 with a fresh token as well: the permission note, after exactly one more request', async () => {
    render(<DiagnosticsView />)
    await waitFor(() => expect(rows()).toHaveLength(6))
    const before = logCalls().length
    refusals = 5
    fireEvent.click(screen.getByTitle('Refresh'))
    await screen.findByText('Only a gateway administrator (Write permission) can read the module log.')
    await new Promise((r) => setTimeout(r, 50))
    expect(logCalls()).toHaveLength(before + 2)
    expect(rows()).toHaveLength(6)
    // Once a refresh is answered (the permission granted), the note goes.
    gatewayLog.push(entry(7, 'ERROR'))
    refusals = 0
    fireEvent.click(screen.getByTitle('Refresh'))
    await waitFor(() => expect(rows()).toHaveLength(7))
    expect(screen.queryByRole('status')).toBeNull()
  })
})
