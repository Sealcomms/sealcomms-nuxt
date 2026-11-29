// Serves the download service worker script (9.6) with the scope header it needs.
import { defineEventHandler, setResponseHeaders } from '#imports'
// @ts-expect-error virtual module registered by the module
import script from '#sealcomms-download-sw'
import { DOWNLOAD_SW_SCOPE } from '../shared'

export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-cache',
    'service-worker-allowed': DOWNLOAD_SW_SCOPE,
    'x-content-type-options': 'nosniff',
  })
  return script as string
})
