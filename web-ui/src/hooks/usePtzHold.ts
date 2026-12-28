import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'
import { apiFetch } from '../utils/apiClient'

/** A held button repeats its move this often; the camera stops by itself 5 s after the last. */
export const PTZ_REPEAT_MS = 2000

/**
 * How long a PTZ command may take before a pad gives up on it. The gateway answers every PTZ
 * request within about 30 s whatever the device's timeout (PtzHandler: at most 15 s for the
 * camera's turn, then 503, and 15 s for the camera's answer, then 504), so this is above the
 * gateway's own bound. apiFetch's 5 s default gave up on a slow camera's move while the gateway
 * was still sending it, reported it failed, and sent the next command.
 */
export const PTZ_TIMEOUT_MS = 40_000

/** How a pad sends its commands: the routes, the caller's credentials, and where failures go. */
export interface PtzTransport {
  moveUrl: (pan: number, tilt: number, zoom: number) => string
  stopUrl: () => string
  /** The request's auth headers (the CSRF token, a camera token), fetched as each command goes. */
  headers: () => Promise<Record<string, string>> | Record<string, string>
  /** A 403: drop the token. The command is then sent once more with a fresh one. */
  onForbidden?: () => void
  credentials?: RequestCredentials
  /** A failed command, already worded with `failed` as its start. */
  report: (message: string) => void
  /** The failure message's start, e.g. "PTZ command failed". */
  failed: string
}

type HoldEvent = React.MouseEvent | React.TouchEvent

/**
 * Press-and-hold PTZ for a pad's buttons, shared by the Connection Browser's PtzPad and the
 * Perspective Camera Viewer's pad.
 *
 * - One command at a time, in order: each is sent once the one before it has been answered (or
 *   given up after PTZ_TIMEOUT_MS). A Stop sent while a move is still in flight (a short tap)
 *   could otherwise reach the camera first, and the camera then moved until its own 5 s timeout.
 * - A command goes out (the first time or again) only while it is still the newest: checked once
 *   its headers have come, just before the request goes, so a held button's queued repeats are
 *   dropped and a move cannot follow its Stop.
 * - A 403 (a CSRF token from a session that has ended) drops the token and sends the command once
 *   more, when the transport says how (onForbidden).
 * - A hold ends when its button is released, and also when that button loses focus (Tab, a click
 *   elsewhere: the keyup then goes to another element) or its touch is cancelled (a scroll
 *   gesture, a system dialog). Only the holding button's: with Pan right held and Tilt up
 *   touched by a second finger (Tilt up then holds), lifting the first finger must not stop the
 *   camera under the second. The window losing focus (Alt-Tab) ends any hold.
 * - A pad that goes (stream closed, camera switched, view changed) while the camera may be moving
 *   sends a Stop, which drops a move still waiting.
 * - A Stop goes to the camera the hold or the last move was for. When the pad is given another
 *   camera during a hold (the viewer's deviceName bound to a dropdown, a script switching
 *   cameras), the first camera is stopped at once, with the credentials it was moving with; the
 *   Stop went to the new camera before, and the first moved until its own timeout.
 */
export function usePtzHold(transport: PtzTransport) {
  const t = useRef(transport)

  const held = useRef<number | null>(null)
  // The button whose hold it is (its pan, tilt, zoom): only that button's release ends it.
  const holder = useRef<string | null>(null)
  // Each command sent, newest last: a command goes out only while it is still the newest.
  const sent = useRef(0)
  // The commands, one at a time.
  const queue = useRef<Promise<void>>(Promise.resolve())
  // The last command was a move: the camera may be moving until a Stop.
  const moving = useRef(false)
  // The Stop route of the camera the hold or the last move was for.
  const stopFor = useRef<string | null>(null)

  // fixedHeaders: the credentials read when the command was made, not when it goes (a Stop for a
  // camera the pad has just left: the pad's token may move to the new camera meanwhile).
  const post = useCallback((url: string, isMove: boolean, fixedHeaders?: Promise<Record<string, string>>) => {
    const mine = ++sent.current
    moving.current = isMove
    const send = async (retry: boolean): Promise<void> => {
      if (sent.current !== mine) return
      const headers = retry && fixedHeaders ? await fixedHeaders : await t.current.headers()
      if (sent.current !== mine) return
      const response = await apiFetch(url, {
        method: 'POST', headers, timeout: PTZ_TIMEOUT_MS,
        ...(t.current.credentials ? { credentials: t.current.credentials } : {}),
      })
      if (response.status === 403 && t.current.onForbidden) {
        t.current.onForbidden()
        if (retry) {
          await send(false)
          return
        }
      }
      if (!response.ok) {
        const text = (await response.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
        t.current.report(`${t.current.failed} (HTTP ${response.status})${text ? `: ${text.slice(0, 160)}` : ''}`)
      }
    }
    const run = () => send(true).catch((e: unknown) => t.current.report(`${t.current.failed}: ${e instanceof Error ? e.message : String(e)}`))
    queue.current = queue.current.then(run)
  }, [])

  const clearHold = useCallback(() => {
    if (held.current !== null) {
      window.clearInterval(held.current)
      held.current = null
    }
    holder.current = null
  }, [])

  const move = useCallback((pan: number, tilt: number, zoom: number) => {
    clearHold()
    const url = t.current.moveUrl(pan, tilt, zoom)
    stopFor.current = t.current.stopUrl()
    post(url, true)
    held.current = window.setInterval(() => post(url, true), PTZ_REPEAT_MS)
    holder.current = `${pan},${tilt},${zoom}`
  }, [post, clearHold])

  const stop = useCallback((fixedHeaders?: Promise<Record<string, string>>) => {
    const url = (held.current !== null || moving.current) && stopFor.current ? stopFor.current : t.current.stopUrl()
    clearHold()
    post(url, false, fixedHeaders)
  }, [post, clearHold])

  // The latest transport for the commands to come; a new camera during a hold or a move stops the
  // camera it was for, with the credentials it had (read now, before the new transport is in).
  useEffect(() => {
    const before = t.current
    const left = (held.current !== null || moving.current) && stopFor.current !== null && transport.stopUrl() !== stopFor.current
    const credentials = left ? Promise.resolve(before.headers()) : undefined
    t.current = transport
    if (left) stop(credentials)
  })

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

  useEffect(() => () => {
    if (held.current !== null || moving.current) stop()
  }, [stop])

  const stopNow = useCallback(() => stop(), [stop])

  // Enter/Space mirror the mouse/touch hold: a native <button> is in the Tab order, but with only
  // onMouseDown/onMouseUp bound, Enter/Space did nothing at all (2.1.1).
  const holdProps = (pan: number, tilt: number, zoom: number) => {
    const button = `${pan},${tilt},${zoom}`
    const press = (e: HoldEvent) => {
      e.preventDefault()
      move(pan, tilt, zoom)
    }
    // Leaving a button that was never pressed, or that is not the one holding, is not a release.
    const release = (e: HoldEvent) => {
      e.preventDefault()
      endHold(button)
    }
    return {
      onMouseDown: press,
      onMouseUp: release,
      onMouseLeave: release,
      onTouchStart: press,
      onTouchEnd: release,
      onTouchCancel: release,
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

  return { holdProps, stop: stopNow }
}
