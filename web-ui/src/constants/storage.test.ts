/**
 * The caller is kept in the browser as a SHA-256, by a bundled implementation (a plain-http gateway
 * has no crypto.subtle). Checked against the standard vectors and WebCrypto's own SHA-256 (which the
 * test runtime has).
 */
import { describe, it, expect } from 'vitest'
import { sha256Hex } from './storage'

const reference = async (s: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

describe('sha256Hex', () => {
  it('gives the FIPS 180-2 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))
      .toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
  })

  it('matches WebCrypto\'s SHA-256 at every length across the block boundaries, and for non-ASCII text', async () => {
    for (let n = 0; n <= 200; n++) {
      const s = 'x'.repeat(n)
      expect(sha256Hex(s)).toBe(await reference(s))
    }
    for (const s of ['default:fc21d410-3a7c-4d1e-9a1b-2f3e4d5c6b7a', 'ldap:José Ñúñez', 'oidc:用户', '🙂']) {
      expect(sha256Hex(s)).toBe(await reference(s))
    }
  })
})
