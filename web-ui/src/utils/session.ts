/**
 * The Connection Browser's gateway session, as far as its live media is concerned.
 *
 * When the session ends while the page is open (a gateway restart, a sign-out), App keeps the
 * views mounted under the sign-in card, so their stream engines would go on receiving video the
 * page may no longer see (WebRTC media is not checked against the session once negotiated, and a
 * proxied MJPEG or fMP4 stream runs up to 15 minutes), and their snapshot timers would go on
 * asking (and being refused). Components that run an engine track it here; App suspends them all
 * when the session ends and starts the suspended ones again once a health check is answered.
 */

/** What App can stop and start again: CameraStreamEngine's own start() and stop(). */
export interface Suspendable {
  start(): void
  stop(): void
}

let active = true
const running = new Set<Suspendable>()
const suspended = new Set<Suspendable>()

/** Whether the page's session is live (false between a refused health check and the next 200). */
export function sessionActive(): boolean {
  return active
}

/** Tracks an engine that has been started; while the session has ended it is stopped at once. */
export function trackEngine(engine: Suspendable): void {
  if (active) {
    running.add(engine)
  } else {
    engine.stop()
    suspended.add(engine)
  }
}

/** Stops tracking an engine its component has stopped for good (unmount, Stop, another camera). */
export function untrackEngine(engine: Suspendable): void {
  running.delete(engine)
  suspended.delete(engine)
}

/** The session has ended: stop every running engine, to start again when it is back. */
export function suspendSession(): void {
  if (!active) return
  active = false
  for (const engine of running) {
    engine.stop()
    suspended.add(engine)
  }
  running.clear()
}

/** The session is back: start again every engine that was running when it ended. */
export function resumeSession(): void {
  if (active) return
  active = true
  for (const engine of suspended) {
    running.add(engine)
    engine.start()
  }
  suspended.clear()
}

/** Forgets every engine (a different user signed in: the views start again from nothing). */
export function forgetEngines(): void {
  running.clear()
  suspended.clear()
}

/** For tests: the engines running and suspended now. */
export function trackedForTest(): { running: number, suspended: number } {
  return { running: running.size, suspended: suspended.size }
}

/** For tests: back to a live session with nothing tracked. */
export function resetSessionForTest(): void {
  active = true
  running.clear()
  suspended.clear()
}
