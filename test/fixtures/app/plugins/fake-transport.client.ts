// Sends the client's requests straight to the playground fake API, in process.
import { handleFakeApi } from '../../../../playground/server/fake/api'

export const testEvents: { notices: string[], ended: string[], headersAsked: number } = { notices: [], ended: [], headersAsked: 0 }

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('sealcomms:client-options', (options) => {
    options.autoRefresh = false
    options.wrapKeyStore = null
    options.fetch = async (input, init) => handleFakeApi(new Request(input as RequestInfo, init), {
      mount: '/api',
      bffSecrets: {},
      requireRouteSignature: false,
      handshakeRoutes: ['/v1/auth/login'],
      excludedRoutes: ['/public/*'],
      publishedExclusions: ['/api/public/*'],
    })
  })
  nuxtApp.hook('sealcomms:notify', ({ key }) => {
    testEvents.notices.push(key)
  })
  nuxtApp.hook('sealcomms:session-end', (ctx) => {
    testEvents.ended.push(ctx.reason)
  })
  nuxtApp.hook('sealcomms:session-headers', (ctx) => {
    testEvents.headersAsked++
    ctx.headers.authorization = 'Bearer test'
  })
  ;(globalThis as Record<string, unknown>).__sealcommsTestEvents = testEvents
  return {
    provide: {
      // Minimal stand-in for @nuxtjs/i18n.
      i18n: {
        te: (key: string) => key === 'sealcomms.unavailable',
        t: (key: string) => (key === 'sealcomms.unavailable' ? 'Serviço indisponível' : key),
      },
    },
  }
})
