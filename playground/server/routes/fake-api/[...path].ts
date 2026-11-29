// Mounts the playground fake API at /fake-api; the module's BFF (/api) forwards to it.
import { handleFakeApi } from '../../fake/api'

export default defineEventHandler(event => handleFakeApi(toWebRequest(event), {
  mount: '/fake-api',
  bffSecrets: { playground: useRuntimeConfig(event).sealcomms.bffSecret },
  requireRouteSignature: true,
  handshakeRoutes: ['/v1/auth/login'],
  excludedRoutes: ['/public/*'],
}))
