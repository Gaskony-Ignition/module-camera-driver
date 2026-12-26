/**
 * Thin fetch wrappers with credentials and timeout.
 * Matches the PLC Emulator apiClient pattern.
 */

const DEFAULT_TIMEOUT = 5000

interface ApiFetchOptions extends RequestInit {
  timeout?: number
}

export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { timeout = DEFAULT_TIMEOUT, ...rest } = options
  return fetch(url, {
    credentials: 'same-origin',
    signal: AbortSignal.timeout(timeout),
    ...rest,
  })
}

export async function apiGet<T>(url: string): Promise<T> {
  const res = await apiFetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

export async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json() as Promise<T>
}

// The session's answer: its CSRF token (null when the caller has no session token to send), or
// unavailable when the session could not be read at all.
interface CsrfAnswer {
  token: string | null
  unavailable: boolean
}

let csrfPromise: Promise<CsrfAnswer> | null = null

/**
 * The gateway web session's CSRF token. The gateway's own web UI reads it from
 * GET /data/app/session (field csrfToken) and sends it as X-CSRF-Token on every write; the
 * module's PTZ POSTs require the same when the caller is signed in with the session cookie.
 *
 * The answer is cached for the page, but only a definite one: a session request that times out
 * (DEFAULT_TIMEOUT, as apiFetch; the signal also ends a stalled body read), fails on the network
 * or is answered with an error status is unavailable for this caller and is forgotten, so the
 * next write asks again. Caching a stalled request would hang every later write (the Diagnostics
 * log, its Refresh, PtzPad) until the page was reloaded.
 */
function csrfToken(): Promise<CsrfAnswer> {
  if (!csrfPromise) {
    const pending: Promise<CsrfAnswer> = fetch('/data/app/session', {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT),
    })
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(j => ({ token: j && typeof j.csrfToken === 'string' ? j.csrfToken : null, unavailable: false }))
      .catch(() => {
        if (csrfPromise === pending) csrfPromise = null
        return { token: null, unavailable: true }
      })
    csrfPromise = pending
  }
  return csrfPromise
}

/**
 * Headers for a state-changing request to the module's routes (the CSRF token), and whether the
 * session could not be read. A session caller's write without the token is refused (403) just as
 * one from a caller without the permission is: `sessionUnavailable` tells the two apart.
 */
export async function gatewayWriteAuth(): Promise<{ headers: Record<string, string>, sessionUnavailable: boolean }> {
  const { token, unavailable } = await csrfToken()
  return { headers: token ? { 'X-CSRF-Token': token } : {}, sessionUnavailable: unavailable }
}

/** Headers for a state-changing request to the module's routes (the CSRF token). */
export async function gatewayWriteHeaders(): Promise<Record<string, string>> {
  return (await gatewayWriteAuth()).headers
}

/** Forget the cached token (after a 403, when the session may have been renewed). */
export function resetCsrfToken(): void {
  csrfPromise = null
}
