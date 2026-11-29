// Mounts the playground fake API at /fake-api; the module's BFF (/api) forwards to it.
import { handleFakeApi } from '../../fake/api'

export default defineEventHandler(event => handleFakeApi(toWebRequest(event), {
  mount: '/fake-api',
  bffSecrets: { playground: useRuntimeConfig(event).sealcomms.bffSecret },
  requireRouteSignature: true,
  handshakeRoutes: ['/v1/auth/login'],
  excludedRoutes: ['/public/*'],
  // Browser-facing paths: the BFF prefix /api is what the browser sees.
  publishedExclusions: ['/api/public/*'],
  // Every browser route the BFF may sign, with the API route it must map to (7.3.1).
  bffRoutes: {
    playground: [
      { browser: 'POST /api/v1/auth/login', api: 'POST /fake-api/v1/auth/login' },
      { browser: 'GET /api/v1/me', api: 'GET /fake-api/v1/me' },
      { browser: '* /api/v1/notes', api: '* /fake-api/v1/notes' },
      { browser: 'POST /api/v1/echo', api: 'POST /fake-api/v1/echo' },
      { browser: 'GET /api/v1/files/{name}', api: 'GET /fake-api/v1/files/{name}' },
      { browser: 'POST /api/sealcomms/incidents', api: 'POST /fake-api/sealcomms/incidents' },
    ],
  },
}))
