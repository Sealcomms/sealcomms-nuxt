// Marks SSR requests that reach the built-in BFF inside the same server process, so the BFF can take
// the user's forwarding values the SSR side established. The token is random per process and never
// leaves it (the BFF strips the header), so a browser cannot forge it.
import { constantTimeEqual, toHex } from '@santosalan/sealcomms/core'

export const INTERNAL_HEADER = 'x-sealcomms-nuxt-internal'

export function internalToken(): string {
  const g = globalThis as { __sealcommsNuxtInternalToken?: string }
  if (!g.__sealcommsNuxtInternalToken) g.__sealcommsNuxtInternalToken = toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)))
  return g.__sealcommsNuxtInternalToken
}

export function isInternalToken(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.length === 64 && constantTimeEqual(value, internalToken())
}
