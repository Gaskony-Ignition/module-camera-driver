import { useCallback, useEffect, useRef } from 'react'
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Square, ZoomIn, ZoomOut } from 'lucide-react'
import { API_ENDPOINTS } from '../constants/api'
import { showToast } from './Toast'
import { apiFetch, gatewayWriteHeaders, resetCsrfToken } from '../utils/apiClient'
import './PtzPad.css'

interface PtzPadProps {
  /** Device name to target — passed straight through to the ptz/move + ptz/stop endpoints. */
  deviceName: string
}

const PAN_TILT_SPEED = 0.5
const ZOOM_SPEED = 0.5

/** A held button repeats its move this often; the camera stops by itself 5 s after the last. */
const REPEAT_MS = 2000

/**
 * Compact PTZ (pan/tilt/zoom) overlay for the gateway Cameras view.
 *
 * Press-and-hold: pressing a directional/zoom button sends a continuous move and repeats it
 * while held (the camera stops itself if the repeats stop arriving); releasing sends stop.
 * Every failed command is reported, at most one toast per two seconds so a held button that
 * keeps failing does not bury the screen.
 */
function PtzPad({ deviceName }: PtzPadProps) {
  const held = useRef<number | null>(null)
  const lastToast = useRef(0)

  const report = useCallback((message: string) => {
    const now = Date.now()
    if (now - lastToast.current < 2000) return
    lastToast.current = now
    showToast(message, 'error')
  }, [])

  const post = useCallback((url: string) => {
    gatewayWriteHeaders()
      .then(headers => apiFetch(url, { method: 'POST', headers }))
      .then(async response => {
        if (response.status === 403) resetCsrfToken()
        if (!response.ok) {
          const text = (await response.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
          report(`PTZ command failed (HTTP ${response.status})${text ? `: ${text.slice(0, 160)}` : ''}`)
        }
      })
      .catch((e: unknown) => report(`PTZ command failed: ${e instanceof Error ? e.message : String(e)}`))
  }, [report])

  const clearHold = useCallback(() => {
    if (held.current !== null) {
      window.clearInterval(held.current)
      held.current = null
    }
  }, [])
  useEffect(() => clearHold, [clearHold])

  const move = useCallback((pan: number, tilt: number, zoom: number) => {
    clearHold()
    const url = API_ENDPOINTS.ptzMove(deviceName, pan, tilt, zoom)
    post(url)
    held.current = window.setInterval(() => post(url), REPEAT_MS)
  }, [deviceName, post, clearHold])

  const stop = useCallback(() => {
    clearHold()
    post(API_ENDPOINTS.ptzStop(deviceName))
  }, [deviceName, post, clearHold])

  const press = useCallback((pan: number, tilt: number, zoom: number) =>
    (e: React.MouseEvent | React.TouchEvent) => {
      e.preventDefault()
      move(pan, tilt, zoom)
    }, [move])

  const release = useCallback((e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault()
    // Leaving a button that was never pressed is not a release.
    if (held.current !== null) stop()
  }, [stop])

  // Enter/Space mirror the mouse/touch hold: a native <button> is already in
  // the Tab order, but with only onMouseDown/onMouseUp bound, Enter/Space did
  // nothing at all (2.1.1) -- these press-and-hold buttons need their own
  // key handlers rather than a plain onClick.
  const holdProps = (pan: number, tilt: number, zoom: number) => ({
    onMouseDown: press(pan, tilt, zoom),
    onMouseUp: release,
    onMouseLeave: release,
    onTouchStart: press(pan, tilt, zoom),
    onTouchEnd: release,
    onKeyDown: (e: React.KeyboardEvent) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
        e.preventDefault()
        move(pan, tilt, zoom)
      }
    },
    onKeyUp: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        stop()
      }
    },
  })

  return (
    <div className="ptz-pad" role="group" aria-label={`PTZ controls for ${deviceName}`}>
      <div className="ptz-pad-grid">
        <span className="ptz-btn-spacer" />
        <button
          type="button"
          className="ptz-btn"
          title="Tilt up"
          aria-label="Tilt up"
          {...holdProps(0, PAN_TILT_SPEED, 0)}
        >
          <ChevronUp size={14} />
        </button>
        <span className="ptz-btn-spacer" />

        <button
          type="button"
          className="ptz-btn"
          title="Pan left"
          aria-label="Pan left"
          {...holdProps(-PAN_TILT_SPEED, 0, 0)}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          className="ptz-btn ptz-btn-stop"
          title="Stop"
          aria-label="Stop PTZ movement"
          onClick={stop}
        >
          <Square size={11} />
        </button>
        <button
          type="button"
          className="ptz-btn"
          title="Pan right"
          aria-label="Pan right"
          {...holdProps(PAN_TILT_SPEED, 0, 0)}
        >
          <ChevronRight size={14} />
        </button>

        <span className="ptz-btn-spacer" />
        <button
          type="button"
          className="ptz-btn"
          title="Tilt down"
          aria-label="Tilt down"
          {...holdProps(0, -PAN_TILT_SPEED, 0)}
        >
          <ChevronDown size={14} />
        </button>
        <span className="ptz-btn-spacer" />
      </div>

      <div className="ptz-pad-zoom">
        <button
          type="button"
          className="ptz-btn"
          title="Zoom in"
          aria-label="Zoom in"
          {...holdProps(0, 0, ZOOM_SPEED)}
        >
          <ZoomIn size={13} />
        </button>
        <button
          type="button"
          className="ptz-btn"
          title="Zoom out"
          aria-label="Zoom out"
          {...holdProps(0, 0, -ZOOM_SPEED)}
        >
          <ZoomOut size={13} />
        </button>
      </div>
    </div>
  )
}

export default PtzPad
