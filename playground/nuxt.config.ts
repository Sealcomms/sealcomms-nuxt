// Playground: the module with its BFF at /api forwarding to the fake API at /fake-api (same app).
export default defineNuxtConfig({
  modules: ['../src/module'],
  devtools: { enabled: false },
  compatibilityDate: '2025-07-15',
  sealcomms: {
    // Playground key only; real apps set NUXT_PUBLIC_SEALCOMMS_PINNED_SIGNING_KEYS.
    pinnedSigningKeys: 'BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo=',
    handshakeRoutes: ['/v1/auth/login'],
    excludedRoutes: ['/public/*'],
    // Build-time copy of what the API publishes (browser-facing paths), needed for plain SSR requests.
    publishedExclusions: ['/api/public/*'],
    loginPath: '/login',
    bff: {
      upstream: '/fake-api',
      clientId: 'playground',
      // Playground secret only; real apps set NUXT_SEALCOMMS_BFF_SECRET.
      secret: 'WDUgpNKe6Vc7L1D8XquAdTm4Kmpbu5RykBYstldM7Os',
    },
  },
})
