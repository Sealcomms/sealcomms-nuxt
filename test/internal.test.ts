import { describe, expect, it } from 'vitest'
import { consumeMarker, issueMarker, MARKER_TTL_MS, stripMarker, INTERNAL_HEADER } from '../src/runtime/internal'

const values = { for: '203.0.113.9', host: 'app.example.test', proto: 'https' }

describe('SSR markers', () => {
  it('vouches once for exactly the registered values', () => {
    const nonce = issueMarker(values)
    expect(consumeMarker(nonce, values)).toEqual(values)
    // Replayed (e.g. leaked to a log): already used up.
    expect(consumeMarker(nonce, values)).toBeNull()
  })

  it('refuses a marker presented with other forwarding values, and burns it', () => {
    const nonce = issueMarker(values)
    expect(consumeMarker(nonce, { ...values, for: '6.6.6.6' })).toBeNull()
    expect(consumeMarker(nonce, values)).toBeNull()
  })

  it('refuses expired, unknown and malformed markers', () => {
    const t = Date.now()
    const nonce = issueMarker(values, t)
    expect(consumeMarker(nonce, values, t + MARKER_TTL_MS + 1)).toBeNull()
    expect(consumeMarker('f'.repeat(64), values)).toBeNull()
    expect(consumeMarker('not-a-marker', values)).toBeNull()
    expect(consumeMarker(null, values)).toBeNull()
  })

  it('strips the header', () => {
    const h = new Headers({ [INTERNAL_HEADER]: issueMarker(values), accept: 'x' })
    expect(stripMarker(h).has(INTERNAL_HEADER)).toBe(false)
    expect(h.get('accept')).toBe('x')
  })
})
