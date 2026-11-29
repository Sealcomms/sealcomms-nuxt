// Test fixture: the module with an in-process transport (no BFF hop), for the client plugin tests.
export default defineNuxtConfig({
  modules: ['../../../src/module'],
  devtools: { enabled: false },
  compatibilityDate: '2025-07-15',
  sealcomms: {
    pinnedSigningKeys: 'BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo=',
    handshakeRoutes: ['/v1/auth/login'],
    excludedRoutes: ['/public/*'],
    publishedExclusions: ['/api/public/*'],
    bindingStorage: 'plain',
    autoStart: false,
    notifyConsole: false,
    messages: { 'sealcomms.generic': 'Custom generic text' },
    bff: { upstream: 'http://api.invalid' },
  },
})
