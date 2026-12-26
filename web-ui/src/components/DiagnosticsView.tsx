import { Fragment, useState, useEffect, useCallback, useRef } from 'react'
import { Activity, RefreshCw, Pause, Play, ArrowDownToLine } from 'lucide-react'
import PageHeader from './PageHeader'
import { API_ENDPOINTS } from '../constants/api'
import { gatewayWriteAuth, resetCsrfToken, apiFetch, apiGet } from '../utils/apiClient'
import { formatUptime } from '../utils/format'
import { useVisibilityAwarePolling } from '../hooks/useVisibilityAwarePolling'
import type {
  DiagnosticsData,
  StreamingInfo,
  Go2RtcInfo,
  Go2RtcStreamsInfo,
  GatewayInfo,
  StreamDetail,
  LogEntry,
  LogsResponse,
} from '../types/device'
import './DiagnosticsView.css'

type LevelFilter = 'ALL' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'
const LEVEL_FILTERS: LevelFilter[] = ['ALL', 'ERROR', 'WARN', 'INFO', 'DEBUG']
const LOG_POLL_MS = 10_000
const DIAG_POLL_MS = 5_000
const MAX_LOG_ENTRIES = 500
const LOG_PAGE = 200
const LOG_NOTE_NO_PERMISSION = 'Only a gateway administrator (Write permission) can read the module log.'
const LOG_NOTE_NO_SESSION = 'The gateway session could not be read, so the log could not be asked for. Trying again at the next refresh.'

/** Returns a CSS colour class name for a progress bar percentage. */
function barColourClass(pct: number): string {
  if (pct > 80) return 'diag-bar-fill--red'
  if (pct > 50) return 'diag-bar-fill--yellow'
  return 'diag-bar-fill--green'
}

function DiagnosticsView() {
  // -- Diagnostics state ---------------------------------------------------
  const [diagData, setDiagData] = useState<DiagnosticsData | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  // -- Log state -----------------------------------------------------------
  const [moduleLogs, setModuleLogs] = useState<LogEntry[]>([])
  const [logNote, setLogNote] = useState('')
  const [logLevel, setLogLevel] = useState<LevelFilter>('ALL')
  const [logPaused, setLogPaused] = useState(false)
  const [logAutoScroll, setLogAutoScroll] = useState(true)

  const allLogsRef = useRef<LogEntry[]>([])
  const lastEventIdRef = useRef<number>(0)
  // logCreated of the log the held entries came from (GatewayLogHandler): it names the log.
  const logCreatedRef = useRef<string | undefined>(undefined)
  // The id of the first entry after lines the panel skipped (a backlog bigger than it holds).
  const logGapRef = useRef<number | null>(null)
  const [logGapBefore, setLogGapBefore] = useState<number | null>(null)
  const logBodyRef = useRef<HTMLDivElement>(null)

  // Note: polling timers are managed by useVisibilityAwarePolling below.

  // -- Diagnostics fetch ---------------------------------------------------

  const fetchDiagnostics = useCallback(async (isManual = false) => {
    try {
      if (isManual) setRefreshing(true)
      const data = await apiGet<DiagnosticsData>(API_ENDPOINTS.diagnostics)
      setDiagData(data)
    } catch {
      // non-critical
    } finally {
      if (isManual) setRefreshing(false)
    }
  }, [])

  // -- Log fetch -----------------------------------------------------------

  // One page of the log route, or null when it gave none. The route needs the gateway's Write
  // permission, and the gateway asks a session caller for its CSRF token on such routes, GETs
  // included. A 403 can be a token from a session that has ended (a gateway restart, a new
  // sign-in): it is dropped and the page asked for once more with a fresh one. Only a second 403
  // means the caller lacks the permission, and only when it carried a token: a request sent
  // without one because the session could not be read (a 5 s timeout, a 503 while the gateway
  // starts) is refused too, and says nothing about the permission. Then the note says so, and the
  // next refresh asks the session again (a failed session request is not kept).
  const fetchLogPage = useCallback(async (after: number, lines: number): Promise<LogsResponse | null> => {
    let url = `${API_ENDPOINTS.logsGateway}?lines=${lines}&moduleOnly=true`
    if (after > 0) url += `&after=${after}`
    let noSession = false
    for (let attempt = 0; attempt < 2; attempt++) {
      const { headers, sessionUnavailable } = await gatewayWriteAuth()
      const res = await apiFetch(url, { headers })
      if (res.status === 403) {
        noSession = sessionUnavailable
        resetCsrfToken()
        continue
      }
      if (!res.ok) return null
      setLogNote('')
      const data: LogsResponse = await res.json()
      return data.success ? data : null
    }
    setLogNote(noSession ? LOG_NOTE_NO_SESSION : LOG_NOTE_NO_PERMISSION)
    return null
  }, [])

  // Holds these entries (once each, oldest first, the newest MAX_LOG_ENTRIES) and moves the cursor
  // past them. A repeated id would repeat a React key and leave rows behind on filtering (Refresh
  // during a poll sends the same cursor twice).
  const holdLogEntries = useCallback((entries: LogEntry[]) => {
    if (entries.length === 0) return
    lastEventIdRef.current = Math.max(lastEventIdRef.current, ...entries.map(e => e.id))
    const byId = new Map(allLogsRef.current.map(e => [e.id, e]))
    for (const e of entries) byId.set(e.id, e)
    allLogsRef.current = [...byId.values()].sort((a, b) => a.id - b.id).slice(-MAX_LOG_ENTRIES)
    // A gap with nothing held before it any more marks nothing.
    if (logGapRef.current !== null && allLogsRef.current[0].id >= logGapRef.current) logGapRef.current = null
    setLogGapBefore(logGapRef.current)
    setModuleLogs([...allLogsRef.current])
  }, [])

  // One refresh: the LOG_PAGE oldest entries above the cursor. When there are more, the newest
  // MAX_LOG_ENTRIES - LOG_PAGE as well: a backlog up to MAX_LOG_ENTRIES (what the panel holds)
  // comes whole, and a bigger one shows the newest lines at once, after a gap marker, instead of
  // walking it oldest-first. At most three requests (a one-line probe tells a gap from two pages
  // that just meet); a log that starts again takes two (the reset page, then the new log's newest
  // from no cursor). Each can be asked twice for a stale CSRF token, so six at most.
  const refreshLogsOnce = useCallback(async () => {
    try {
      for (;;) {
        const after = lastEventIdRef.current
        const data = await fetchLogPage(after, LOG_PAGE)
        if (!data) return
        const created = typeof data.logCreated === 'string' ? data.logCreated : undefined
        const newLog = (typeof data.newestId === 'number' && data.newestId < after)
          || (created !== undefined && logCreatedRef.current !== undefined && created !== logCreatedRef.current)
        if (created !== undefined) logCreatedRef.current = created
        if (after > 0 && newLog) {
          // The gateway's log started again (system_logs.idb recreated, ids from 1): the held
          // entries belong to a log that is gone and the cursor would hide the new log's first
          // entries, or all of them. logCreated tells even once the new log has passed the cursor.
          lastEventIdRef.current = 0
          allLogsRef.current = []
          logGapRef.current = null
          setLogGapBefore(null)
          setModuleLogs([])
          continue
        }
        const page: LogEntry[] = data.entries || []
        holdLogEntries(page)
        if (after === 0 || !data.hasMore || page.length === 0) return

        const tailLines = MAX_LOG_ENTRIES - LOG_PAGE
        const newest = await fetchLogPage(0, tailLines)
        if (!newest) return
        // Another log by now: the next refresh resets on its first page.
        if (typeof newest.logCreated === 'string' && newest.logCreated !== logCreatedRef.current) return
        const tail: LogEntry[] = newest.entries || []
        if (tail.length === 0) return
        const pageTop = Math.max(...page.map(e => e.id))
        const tailBottom = Math.min(...tail.map(e => e.id))
        // Fewer than asked for is every line of the module's there is, and newest lines that reach
        // down into the first page meet it. Otherwise only the line after the first page tells
        // whether any were skipped between the two (ids are shared with other loggers).
        if (tail.length >= tailLines && tailBottom > pageTop) {
          const next = await fetchLogPage(pageTop, 1)
          if (!next) return
          if (typeof next.logCreated === 'string' && next.logCreated !== logCreatedRef.current) return
          const nextId = next.entries?.[0]?.id
          if (nextId !== undefined && nextId < tailBottom) logGapRef.current = tailBottom
        }
        holdLogEntries(tail)
        return
      }
    } catch {
      // silently ignore -- log panel is non-critical
    }
  }, [fetchLogPage, holdLogEntries])

  // One log refresh at a time. Two that overlap send the same cursor, and the second to finish
  // would set the gap marker from its own tail, between rows the first one held unbroken. A poll
  // that comes while one runs is skipped (the one running covers it); a Refresh (manual) runs once
  // more after it, so it still fetches what arrived meanwhile. Pause stops the 10 s feed; Refresh
  // still fetches the log once, and it stays paused.
  const logBusyRef = useRef(false)
  const logAgainRef = useRef(false)
  const fetchLogs = useCallback(async (manual = false) => {
    if (logPaused && !manual) return
    if (logBusyRef.current) {
      if (manual) logAgainRef.current = true
      return
    }
    logBusyRef.current = true
    try {
      do {
        logAgainRef.current = false
        await refreshLogsOnce()
      } while (logAgainRef.current)
    } finally {
      logBusyRef.current = false
    }
  }, [logPaused, refreshLogsOnce])

  // -- Auto-scroll to bottom when new entries arrive -----------------------

  useEffect(() => {
    if (logAutoScroll && logBodyRef.current) {
      logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight
    }
  }, [moduleLogs, logAutoScroll])

  // -- Polling (Sprint 3 perf: pauses when tab hidden) ---------------------

  useVisibilityAwarePolling(() => fetchDiagnostics(), DIAG_POLL_MS)
  useVisibilityAwarePolling(() => fetchLogs(), LOG_POLL_MS)

  // -- Filtered logs -------------------------------------------------------

  const filteredLogs = logLevel === 'ALL'
    ? moduleLogs
    : moduleLogs.filter(e => e.level === logLevel)

  // -- Derived diagnostics values ------------------------------------------

  const streaming: StreamingInfo = diagData?.streaming ?? {
    activeSnapshots: 0, maxSnapshots: 50, activeStreams: 0, maxStreams: 20, connectedClients: 0,
  }
  const go2rtc: Go2RtcInfo = diagData?.go2rtc ?? {
    alive: false, pid: 0, vmRssKb: 0, uptimeMs: 0, restartCount: 0,
  }
  const go2rtcStreams: Go2RtcStreamsInfo = diagData?.go2rtcStreams ?? {
    registeredStreams: 0, activeProducers: 0, activeConsumers: 0, streams: [],
  }
  const gateway: GatewayInfo = diagData?.gateway ?? {
    heapUsedMb: 0, heapMaxMb: 0, heapPercent: 0, threadCount: 0,
  }

  const snapPct = streaming.maxSnapshots > 0
    ? (streaming.activeSnapshots / streaming.maxSnapshots) * 100 : 0
  const strmPct = streaming.maxStreams > 0
    ? (streaming.activeStreams / streaming.maxStreams) * 100 : 0
  const heapPct = gateway.heapPercent >= 0 ? gateway.heapPercent : 0

  // -- Render --------------------------------------------------------------

  return (
    <div className="diagnostics-view">
      {/* Header */}
      <PageHeader icon={Activity} title="Diagnostics" subtitle="Resource usage and system health">
        <button
          className="diagnostics-refresh-btn"
          onClick={() => { fetchDiagnostics(true); fetchLogs(true) }}
          disabled={refreshing}
          title="Refresh"
        >
          <RefreshCw size={14} className={refreshing ? 'spinning' : ''} />
        </button>
      </PageHeader>

      {/* Diagnostics cards grid */}
      <div className="diag-grid">
        {/* Streaming Activity */}
        <div className="diag-section">
          <div className="diag-section-title">Streaming Activity</div>
          <div className="diag-row">
            <span className="diag-label">Snapshots</span>
            <span className="diag-row-right">
              <span className="diag-value">
                {streaming.activeSnapshots} / {streaming.maxSnapshots}
              </span>
              <span className="diag-bar-track">
                <span
                  className={`diag-bar-fill ${barColourClass(snapPct)}`}
                  style={{ width: `${Math.min(100, snapPct)}%` }}
                />
              </span>
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Streams</span>
            <span className="diag-row-right">
              <span className="diag-value">
                {streaming.activeStreams} / {streaming.maxStreams}
              </span>
              <span className="diag-bar-track">
                <span
                  className={`diag-bar-fill ${barColourClass(strmPct)}`}
                  style={{ width: `${Math.min(100, strmPct)}%` }}
                />
              </span>
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Connected IPs</span>
            <span className="diag-value">{streaming.connectedClients}</span>
          </div>
        </div>

        {/* go2rtc Process */}
        <div className="diag-section">
          <div className="diag-section-title">go2rtc Process</div>
          <div className="diag-row">
            <span className="diag-label">Status</span>
            <span className="diag-value">
              <span className={`status-dot ${go2rtc.alive ? 'alive' : 'dead'}`} />
              {go2rtc.alive ? 'Running' : 'Stopped'}
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">PID</span>
            <span className="diag-value">{go2rtc.pid || '-'}</span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Memory (RSS)</span>
            <span className="diag-value">
              {go2rtc.vmRssKb ? `${(go2rtc.vmRssKb / 1024).toFixed(1)} MB` : '-'}
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Uptime</span>
            <span className="diag-value">
              {go2rtc.uptimeMs > 0 ? formatUptime(go2rtc.uptimeMs) : '-'}
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Restarts</span>
            <span className="diag-value">{go2rtc.restartCount}</span>
          </div>
        </div>

        {/* go2rtc Streams */}
        <div className="diag-section">
          <div className="diag-section-title">go2rtc Streams</div>
          <div className="diag-row">
            <span className="diag-label">Registered</span>
            <span className="diag-value">{go2rtcStreams.registeredStreams}</span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Active Producers</span>
            <span className="diag-value">{go2rtcStreams.activeProducers}</span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Active Consumers</span>
            <span className="diag-value">{go2rtcStreams.activeConsumers}</span>
          </div>
          {go2rtcStreams.streams.length > 0 && (
            <div className="stream-details-grid">
              {go2rtcStreams.streams.map((st: StreamDetail, idx: number) => (
                <div key={st.name || idx} className="stream-card">
                  <div className="stream-card-name">{st.name || '?'}</div>
                  <div className="stream-card-row">
                    <span className="stream-card-label">Codec</span>
                    <span className="stream-card-value">
                      {st.producerTracks?.length ? st.producerTracks.join(', ') : '-'}
                    </span>
                  </div>
                  <div className="stream-card-row">
                    <span className="stream-card-label">Bitrate</span>
                    <span className="stream-card-value">
                      {st.bitrateKbps != null && st.bitrateKbps > 0 ? `${st.bitrateKbps} kbps` : '0 kbps'}
                    </span>
                  </div>
                  <div className="stream-card-row">
                    <span className="stream-card-label">Viewers</span>
                    <span className="stream-card-value">
                      {st.consumers || 0}
                      {st.deduplication && <span className="dedup-badge">DEDUP</span>}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
          {go2rtcStreams.streams.length === 0 && (
            <div className="stream-no-data">No active streams</div>
          )}
        </div>

        {/* Gateway JVM Stats */}
        <div className="diag-section">
          <div className="diag-section-title">Gateway JVM</div>
          <div className="diag-row">
            <span className="diag-label">Heap</span>
            <span className="diag-row-right">
              <span className="diag-value">
                {gateway.heapMaxMb > 0
                  ? `${gateway.heapUsedMb} / ${gateway.heapMaxMb} MB`
                  : '-'}
              </span>
              <span className="diag-bar-track">
                <span
                  className={`diag-bar-fill ${barColourClass(heapPct)}`}
                  style={{ width: `${Math.min(100, heapPct)}%` }}
                />
              </span>
            </span>
          </div>
          <div className="diag-row">
            <span className="diag-label">Threads</span>
            <span className="diag-value">{gateway.threadCount || '-'}</span>
          </div>
        </div>
      </div>

      {/* Auto-refresh note */}
      <div className="diag-auto-note">
        <span className="live-dot" />
        Auto-refreshing every {DIAG_POLL_MS / 1000} seconds while this view is active
      </div>

      {/* ---- Module Logs ---- */}
      <div className="diag-logs-panel">
        <div className="diag-logs-header">
          <span className="diag-logs-header__title">Gateway Logs</span>
          <div className="diag-logs-controls">
            <div className="diag-logs-filters">
              {LEVEL_FILTERS.map(lv => (
                <button
                  key={lv}
                  className={`diag-logs-pill ${logLevel === lv ? 'diag-logs-pill--active' : ''}`}
                  onClick={() => setLogLevel(lv)}
                >
                  {lv}
                </button>
              ))}
            </div>
            <button
              className={`diag-logs-icon-btn ${logPaused ? 'diag-logs-icon-btn--warning' : ''}`}
              onClick={() => setLogPaused(v => !v)}
              title={logPaused ? 'Resume live logs' : 'Pause live logs'}
            >
              {logPaused ? <Play size={12} /> : <Pause size={12} />}
            </button>
            <button
              className={`diag-logs-icon-btn ${logAutoScroll ? 'diag-logs-icon-btn--active' : ''}`}
              onClick={() => setLogAutoScroll(v => !v)}
              title={logAutoScroll ? 'Auto-scroll enabled' : 'Auto-scroll disabled'}
            >
              <ArrowDownToLine size={12} />
            </button>
          </div>
        </div>

        {logNote && <div className="diag-logs-note" role="status">{logNote}</div>}
        <div className="diag-logs-body" ref={logBodyRef} tabIndex={0} role="log" aria-label="Gateway log entries">
          {filteredLogs.length === 0 ? (
            <div className="diag-logs-empty">No log entries found</div>
          ) : (
            filteredLogs.map((entry, idx) => (
              <Fragment key={entry.id || idx}>
              {logGapBefore !== null && entry.id >= logGapBefore && (idx === 0 || filteredLogs[idx - 1].id < logGapBefore) && (
                <div className="diag-logs-gap" role="separator" aria-label="Skipped log lines">
                  Lines skipped: more arrived than this panel holds ({MAX_LOG_ENTRIES}). The newest follow; the gateway&apos;s own log has them all.
                </div>
              )}
              <div className="diag-logs-entry">
                <span className="diag-logs-entry__ts">
                  {new Date(entry.timestampMs).toLocaleString()}
                </span>
                <span className={`diag-logs-entry__level diag-logs-entry__level--${entry.level}`}>
                  {entry.level}
                </span>
                <span className="diag-logs-entry__msg">{entry.message}</span>
              </div>
              </Fragment>
            ))
          )}
        </div>

        <div className="diag-logs-status">
          <span>{filteredLogs.length} entries (module only)</span>
          <span>{logPaused ? 'Paused' : `Auto-refresh: ${LOG_POLL_MS / 1000}s`}</span>
        </div>
      </div>
    </div>
  )
}

export default DiagnosticsView
