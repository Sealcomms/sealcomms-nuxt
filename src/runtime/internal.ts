// Single-use markers for SSR requests that reach the built-in BFF inside the same server process.
// The SSR side registers the forwarding values it established for the user and sends a random nonce;
// the BFF consumes the nonce once, only within a few seconds, and only if the request still carries
// exactly those values. A marker that leaks (logs, a proxy) is therefore worthless: it is used up or
// expired, and it vouches for nothing else. The header is stripped everywhere else (server plugin).
import { toHex } from '@santosalan/sealcomms/core'

export const INTERNAL_HEADER = 'x-sealcomms-nuxt-internal'
export const MARKER_TTL_MS = 10_000
const MAX_MARKERS = 10_000

export interface MarkedForwarding {
  for?: string
  host?: string
  proto?: string
}

interface Entry { values: MarkedForwarding, expires: number }

function registry(): Map<string, Entry> {
  const g = globalThis as { __sealcommsNuxtMarkers?: Map<string, Entry> }
  g.__sealcommsNuxtMarkers ??= new Map()
  return g.__sealcommsNuxtMarkers
}

function prune(map: Map<string, Entry>, now: number): void {
  for (const [k, e] of map) if (e.expires <= now) map.delete(k)
  // Oldest first (insertion order) when an abnormal burst fills the registry.
  while (map.size >= MAX_MARKERS) map.delete(map.keys().next().value as string)
}

/** Registers the values for one request and returns the nonce to send in INTERNAL_HEADER. */
export function issueMarker(values: MarkedForwarding, now = Date.now()): string {
  const map = registry()
  prune(map, now)
  const nonce = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)))
  map.set(nonce, { values: { ...values }, expires: now + MARKER_TTL_MS })
  return nonce
}

/**
 * Consumes a marker: returns the vouched values when the nonce is known, not expired, and `seen`
 * matches them exactly; null otherwise. A nonce is removed on first use, whatever the outcome.
 */
export function consumeMarker(nonce: string | null | undefined, seen: MarkedForwarding, now = Date.now()): MarkedForwarding | null {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce)) return null
  const map = registry()
  const entry = map.get(nonce)
  if (!entry) return null
  map.delete(nonce)
  if (entry.expires <= now) return null
  const same = (a?: string, b?: string) => (a ?? '') === (b ?? '')
  if (!same(entry.values.for, seen.for) || !same(entry.values.host, seen.host) || !same(entry.values.proto, seen.proto)) return null
  return { ...entry.values }
}

/** Removes the marker header from a Headers object (every path that builds API headers). */
export function stripMarker(headers: Headers): Headers {
  headers.delete(INTERNAL_HEADER)
  return headers
}
