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
 * How long a PTZ command may take before the pad gives up on it: longer than the gateway's call
 * to a camera with the default timeout can take (10 s each for the connection, the connect and
 * the response). The default 5 s gave up on a slow camera's move while the gateway was still
 * sending it, reported it failed, and sent the next command. The gateway also takes a camera's
 * commands one at a time, in order, so a camera with a longer timeout still gets them in order.
 */
const PTZ_TIMEOUT_MS = 40_000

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
  // The button whose hold it is (its pan, tilt, zoom): only that button's release ends it.
  const holder = useRef<string | null>(null)
  const lastToast = useRef(0)

  const report = useCallback((message: string) => {
    const now = Date.now()
    if (now - lastToast.current < 2000) return
    lastToast.current = now
    showToast(message, 'error')
  }, [])

  // Each command sent, newest last: a command goes out only while it is still the newest.
  const sent = useRef(0)
  // The commands, one at a time: each is sent once the one before it has been answered.
  const queue = useRef<Promise<void>>(Promise.resolve())
  // The last command was a move: the camera may be moving until a Stop.
  const moving = useRef(false)

  // One command at a time, in order. The gateway runs each request on its own thread with its
  // own SOAP call to the camera, so a Stop sent while a move is still in flight (a short tap) can
  // reach the camera first, and the camera then moves until its own 5 s timeout. A command waits
  // for the one before it, and goes out (the first time or again) only while it is still the
  // newest: checked once its token has come, just before the request goes, so queued repeats of a
  // move are dropped and a move cannot follow its Stop.
  //
  // A 403 can be a CSRF token from a session that has ended (a gateway restart, a new sign-in) or
  // one the session could not give: the token is dropped and the command sent once more with a
  // fresh one, so a Stop on release still reaches the camera.
  const post = useCallback((url: string, isMove: boolean) => {
    const mine = ++sent.current
    moving.current = isMove
    const send = async (retry: boolean): Promise<void> => {
      if (sent.current !== mine) return
      const headers = await gatewayWriteHeaders()
      if (sent.current !== mine) return
      const response = await apiFetch(url, { method: 'POST', headers, timeout: PTZ_TIMEOUT_MS })
      if (response.status === 403) {
        resetCsrfToken()
        if (retry) {
          await send(false)
          return
        }
      }
      if (!response.ok) {
        const text = (await response.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        report(`PTZ command failed (HTTP ${response.status})${text ? `: ${text.slice(0, 160)}` : ''}`)
      }
    }
    const run = () => send(true).catch((e: unknown) => report(`PTZ command failed: ${e instanceof Error ? e.message : String(e)}`))
    queue.current = queue.current.then(run)
  }, [report])

  const clearHold = useCallback(() => {
    if (held.current !== null) {
      window.clearInterval(held.current)
      held.current = null
    }
    holder.current = null
  }, [])

  const move = useCallback((pan: number, tilt: number, zoom: number) => {
    clearHold()
    const url = API_ENDPOINTS.ptzMove(deviceName, pan, tilt, zoom)
    post(url, true)
    held.current = window.setInterval(() => post(url, true), REPEAT_MS)
    holder.current = `${pan},${tilt},${zoom}`
  }, [deviceName, post, clearHold])

  const stop = useCallback(() => {
    clearHold()
    post(API_ENDPOINTS.ptzStop(deviceName), false)
  }, [deviceName, post, clearHold])

  // A hold ends when its button is released, and also when that button loses focus (Tab, a
  // click elsewhere: the keyup then goes to another element) or its touch is cancelled (a scroll
  // gesture, a system dialog); otherwise the 2 s repeat ran on and the camera kept moving. Only
  // the holding button's: with Pan right held and Tilt up touched by a second finger (Tilt up
  // then holds), lifting the first finger must not stop the camera under the second. The window
  // losing focus (Alt-Tab) ends any hold.
  const endHold = useCallback((button?: string) => {
    if (held.current === null) return
    if (button !== undefined && button !== holder.current) return
    stop()
  }, [stop])
  useEffect(() => {
    const onWindowBlur = () => endHold()
    window.addEventListener('blur', onWindowBlur)
    return () => window.removeEventListener('blur', onWindowBlur)
  }, [endHold])

  // When the pad goes (stream closed, camera switched, view changed) while the camera may be
  // moving (a hold, or a move still waiting to go out), it sends a Stop: the Stop is then the
  // newest command, so a move still waiting is dropped.
  const stopRef = useRef(stop)
  useEffect(() => { stopRef.current = stop }, [stop])
  useEffect(() => () => {
    if (held.current !== null || moving.current) stopRef.current()
  }, [])

  const press = useCallback((pan: number, tilt: number, zoom: number) =>
    (e: React.MouseEvent | React.TouchEvent) => {
      e.preventDefault()
      move(pan, tilt, zoom)
    }, [move])

  // Leaving a button that was never pressed, or that is not the one holding, is not a release.
  const release = useCallback((button: string) => (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault()
    endHold(button)
  }, [endHold])

  // Enter/Space mirror the mouse/touch hold: a native <button> is already in
  // the Tab order, but with only onMouseDown/onMouseUp bound, Enter/Space did
  // nothing at all (2.1.1) -- these press-and-hold buttons need their own
  // key handlers rather than a plain onClick.
  const holdProps = (pan: number, tilt: number, zoom: number) => {
    const button = `${pan},${tilt},${zoom}`
    return {
      onMouseDown: press(pan, tilt, zoom),
      onMouseUp: release(button),
      onMouseLeave: release(button),
      onTouchStart: press(pan, tilt, zoom),
      onTouchEnd: release(button),
      onTouchCancel: release(button),
      onBlur: () => endHold(button),
      onKeyDown: (e: React.KeyboardEvent) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault()
          move(pan, tilt, zoom)
        }
      },
      onKeyUp: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          endHold(button)
        }
      },
    }
  }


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
