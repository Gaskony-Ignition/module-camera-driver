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
 * Whose per-user data this browser holds, kept across page loads: a second person usually arrives
 * by a full page load ("Log In to Gateway" is a navigation), where the page has no memory of who
 * used it last. Stored as a SHA-256 of health's `caller`, never the caller itself, so the browser
 * does not say who used the page last; it is only ever compared.
 */
export const CALLER_KEY = 'camera-driver-caller'

/**
 * SHA-256 of a string (UTF-8), as hex. Bundled rather than `crypto.subtle`, which browsers offer
 * only in a secure context: a gateway on plain http (the usual http://host:8088) has none. It is
 * also synchronous, so the compare in App needs no await between the answer and the clear.
 */
export function sha256Hex(text: string): string {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const bytes = new TextEncoder().encode(text)
  // Padding: 0x80, zeros, then the bit length as a 64-bit big-endian number.
  const total = Math.ceil((bytes.length + 9) / 64) * 64
  const msg = new Uint8Array(total)
  msg.set(bytes)
  msg[bytes.length] = 0x80
  const view = new DataView(msg.buffer)
  const bits = bytes.length * 8
  view.setUint32(total - 8, Math.floor(bits / 0x100000000))
  view.setUint32(total - 4, bits >>> 0)
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0
    H[1] = (H[1] + b) >>> 0
    H[2] = (H[2] + c) >>> 0
    H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0
    H[5] = (H[5] + f) >>> 0
    H[6] = (H[6] + g) >>> 0
    H[7] = (H[7] + h) >>> 0
  }
  return H.map(x => x.toString(16).padStart(8, '0')).join('')
}

/** What is stored for a caller: its SHA-256. */
export function callerTag(caller: string): string {
  return sha256Hex(caller)
}

/** The tag of the caller the stored per-user data belongs to, or null if none is recorded. */
export function storedCaller(): string | null {
  try {
    return localStorage.getItem(CALLER_KEY)
  } catch {
    return null
  }
}

/** Records the caller (by its tag) the per-user data now belongs to. */
export function storeCaller(tag: string): void {
  try {
    localStorage.setItem(CALLER_KEY, tag)
  } catch {
    // storage unavailable: nothing is kept for anyone
  }
}

// The caller (tag) this page's views were made for: null until the page's first answer.
let viewsOwner: string | null = null

/** Set by App on each answer: the caller this page's views now belong to. */
export function setViewsOwner(tag: string | null): void {
  viewsOwner = tag
}

/**
 * Writes one of the per-user keys, unless the browser's stored data now belongs to someone else:
 * a tab still open for the last user must not write that user's groups or events over the next
 * user's, in the time before it learns of the change.
 */
export function writePerUser(key: string, value: string): void {
  if (storedCaller() !== viewsOwner) return
  try {
    localStorage.setItem(key, value)
  } catch {
    // storage full or unavailable: the view keeps it in memory only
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
