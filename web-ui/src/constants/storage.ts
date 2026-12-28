/** The Connection Browser's localStorage keys. */

/** Live View's own: its grid size, chosen group, groups and event log. */
export const LIVE_VIEW_KEYS = {
  gridSize: 'camera-driver-grid-size',
  gridGroup: 'camera-driver-grid-group',
  gridGroups: 'camera-driver-grid-groups',
  gridEvents: 'camera-driver-grid-events',
}

/**
 * What one user leaves in this browser that the next user should not see: Live View's groups,
 * the group chosen, and its event log (camera names, stream errors). Cleared when a different
 * user signs in (App). The grid size and the view last open are layout, and are kept.
 */
export const PER_USER_KEYS = [LIVE_VIEW_KEYS.gridGroup, LIVE_VIEW_KEYS.gridGroups, LIVE_VIEW_KEYS.gridEvents]

/**
 * The user the per-user data above belongs to (health's `caller`), kept across page loads: a
 * second person usually arrives by a full page load ("Log In to Gateway" is a navigation), where
 * the page has no memory of who used it last.
 */
export const CALLER_KEY = 'camera-driver-caller'

/** The caller the stored per-user data belongs to, or null if none is recorded. */
export function storedCaller(): string | null {
  try {
    return localStorage.getItem(CALLER_KEY)
  } catch {
    return null
  }
}

/** Records the caller the per-user data now belongs to. */
export function storeCaller(caller: string): void {
  try {
    localStorage.setItem(CALLER_KEY, caller)
  } catch {
    // storage unavailable: nothing is kept for anyone
  }
}

/** Clears the previous user's per-user data (another user has signed in). */
export function clearPerUserData(): void {
  for (const key of PER_USER_KEYS) {
    try {
      localStorage.removeItem(key)
    } catch {
      // storage unavailable: nothing was kept
    }
  }
}
