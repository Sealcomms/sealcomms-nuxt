// Start-up checks of the BFF configuration: one clear warning per problem, never the secret itself.
import { defineNitroPlugin } from 'nitropack/runtime'
import { signerFor } from './bff'
import { sealcommsBffSettings } from './utils/sealcomms'

export default defineNitroPlugin(() => {
  const settings = sealcommsBffSettings()
  if (!settings.enabled) return
  const signer = signerFor(settings)
  if (!signer.configured) {
    console.warn(`[sealcomms] BFF is not configured: ${signer.problem}. Sealed requests will be answered 503 misconfigured. Set NUXT_SEALCOMMS_BFF_CLIENT_ID and NUXT_SEALCOMMS_BFF_SECRET.`)
  }
  if (!settings.upstream) console.warn('[sealcomms] BFF upstream is not configured (NUXT_SEALCOMMS_UPSTREAM)')
  if (settings.trustForwardedHeaders && (settings.trustedProxies?.length ?? 0) === 0) {
    console.warn('[sealcomms] trustForwardedHeaders is on but trustedProxies is empty: forwarded headers are ignored')
  }
})
