import { useCallback, useRef } from 'react'
import { ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Square, ZoomIn, ZoomOut } from 'lucide-react'
import { API_ENDPOINTS } from '../constants/api'
import { showToast } from './Toast'
import { gatewayWriteHeaders, resetCsrfToken } from '../utils/apiClient'
import { usePtzHold } from '../hooks/usePtzHold'
import './PtzPad.css'

interface PtzPadProps {
  /** Device name to target — passed straight through to the ptz/move + ptz/stop endpoints. */
  deviceName: string
}

const PAN_TILT_SPEED = 0.5
const ZOOM_SPEED = 0.5

/**
 * Compact PTZ (pan/tilt/zoom) overlay for the gateway Cameras view.
 *
 * Press-and-hold: pressing a directional/zoom button sends a continuous move and repeats it
 * while held (the camera stops itself if the repeats stop arriving); releasing sends stop. The
 * hold, the order of commands and the Stop on unmount are usePtzHold's, shared with the
 * Perspective Camera Viewer's pad. Requests carry the gateway session's CSRF token; a 403 for a
 * stale one drops it and sends the command once more. Every failed command is reported, at most
 * one toast per two seconds so a held button that keeps failing does not bury the screen.
 */
function PtzPad({ deviceName }: PtzPadProps) {
  const lastToast = useRef(0)

  const report = useCallback((message: string) => {
    const now = Date.now()
    if (now - lastToast.current < 2000) return
    lastToast.current = now
    showToast(message, 'error')
  }, [])

  const { holdProps, stop } = usePtzHold({
    moveUrl: (pan, tilt, zoom) => API_ENDPOINTS.ptzMove(deviceName, pan, tilt, zoom),
    stopUrl: () => API_ENDPOINTS.ptzStop(deviceName),
    headers: gatewayWriteHeaders,
    onForbidden: resetCsrfToken,
    report,
    failed: 'PTZ command failed',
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
