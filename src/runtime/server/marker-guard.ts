// Removes the SSR marker header from every request except those for the built-in BFF route, so it
// can never reach other handlers, proxies (routeRules, proxyRequest) or their logs.
import type { H3Event } from 'h3'
import { defineNitroPlugin } from 'nitropack/runtime'
import { INTERNAL_HEADER } from '../internal'
import { sealcommsBffApiPath, sealcommsBffSettings } from './utils/sealcomms'

export function stripMarkerFromEvent(event: H3Event): void {
  const node = event.node?.req?.headers as Record<string, unknown> | undefined
  if (node && INTERNAL_HEADER in node) delete node[INTERNAL_HEADER]
  const cached = (event as unknown as { _headers?: Headers })._headers
  if (cached && typeof cached.delete === 'function') cached.delete(INTERNAL_HEADER)
}

export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('request', (event) => {
    const node = event.node?.req?.headers as Record<string, unknown> | undefined
    if (!node || !(INTERNAL_HEADER in node)) return
    if (sealcommsBffSettings(event).enabled && sealcommsBffApiPath(event) !== null) return
    stripMarkerFromEvent(event)
  })
})
