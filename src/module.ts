import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { addImports, addPlugin, addServerHandler, addServerImports, addServerPlugin, addTemplate, createResolver, defineNuxtModule, useLogger } from '@nuxt/kit'
import { defu } from 'defu'
import type { EndpointPaths, MessageKey } from '@santosalan/sealcomms'
import {
  DEFAULT_ENDPOINT_PATHS,
  DOWNLOAD_SW_SCOPE,
  absoluteLookingPatterns,
  invalidPathPatterns,
  resolveApiBase,
  joinPath,
  toList,
  type BindingStorageOption,
  type SealcommsPrivateRuntimeConfig,
  type SealcommsPublicRuntimeConfig,
  type SsrMode,
} from './runtime/shared'

export type { SealcommsNuxt, SealcommsHooks, SealcommsSessionEndContext, SealcommsDownloadOptions } from './runtime/types'
export type { SealcommsPublicRuntimeConfig, SealcommsPrivateRuntimeConfig } from './runtime/shared'

export interface ModuleOptions {
  /** Base URL the browser calls. Default: the BFF prefix (same origin). Env: NUXT_PUBLIC_SEALCOMMS_API_BASE. */
  apiBase?: string
  /**
   * Pinned Ed25519 public keys (comma-separated or list), inlined into the client bundle at build time.
   * Default: SEALCOMMS_PINNED_SIGNING_KEYS of the build environment. Not changeable at start (spec 2.4).
   */
  pinnedSigningKeys?: string | string[]
  /**
   * Also accept pins from NUXT_PUBLIC_SEALCOMMS_RUNTIME_PINNED_SIGNING_KEYS at start. Default false.
   * Voids the guarantee of spec 2.4: whoever controls the serving process can change the pins.
   */
  allowRuntimePins?: boolean
  /**
   * Build-time copy of the API's published exclusions (`published_exclusions`), relative to the API base
   * path like every list (spec 4.7), e.g. '/public/*'. Server-side (SSR) requests go out in plain only when they match this
   * list and `excludedRoutes`; in the browser it is an extra condition on the verified list.
   * Default: SEALCOMMS_PUBLISHED_EXCLUSIONS of the build environment.
   */
  publishedExclusions?: string | string[]
  /** Dev mode (unsigned answers without pins). Only ever active in `nuxi dev`. Default: `nuxt.options.dev`. */
  dev?: boolean
  bindingStorage?: BindingStorageOption
  storage?: 'local' | 'session'
  storageKey?: string
  credentials?: '' | 'omit' | 'same-origin' | 'include'
  endpoints?: Partial<EndpointPaths>
  handshakeRoutes?: string | string[]
  loginRoutes?: string | string[]
  excludedRoutes?: string | string[]
  /** Page to go to when the session ends; '' disables the redirect. Default '/login'. */
  loginPath?: string
  /** Start the client (stored session + details) once the app is mounted. Default true. */
  autoStart?: boolean
  /** Protected requests during SSR: 'throw' (default) rejects, 'skip' resolves empty. Never sent in plain. */
  ssr?: SsrMode
  /** Also log notices to the console. Default true. */
  notifyConsole?: boolean
  /** Resolve message keys through `$i18n` (@nuxtjs/i18n) when present. Default true. */
  i18n?: boolean
  messages?: Partial<Record<MessageKey, string>>
  serviceWorker?: boolean | {
    enabled?: boolean
    /** Path the worker script is served at. Default '/sealcomms-download-sw.js'. */
    path?: string
  }
  bff?: boolean | {
    enabled?: boolean
    /** Route prefix of the built-in proxy. Default '/api'. */
    prefix?: string
    /** Env: NUXT_SEALCOMMS_BFF_CLIENT_ID (or SEALCOMMS_BFF_CLIENT_ID). */
    clientId?: string
    /** Env: NUXT_SEALCOMMS_BFF_SECRET (or SEALCOMMS_BFF_SECRET). Prefer the environment. */
    secret?: string
    /** API base URL to forward to. Env: NUXT_SEALCOMMS_UPSTREAM. */
    upstream?: string
    /** Read x-forwarded-* from trusted proxies. Env: NUXT_SEALCOMMS_TRUST_FORWARDED_HEADERS. Default false. */
    trustForwardedHeaders?: boolean
    /** IPs/CIDRs of the front proxies allowed to set x-forwarded-*. Env: NUXT_SEALCOMMS_TRUSTED_PROXIES. */
    trustedProxies?: string | string[]
  }
}

declare module '@nuxt/schema' {
  interface PublicRuntimeConfig {
    sealcomms: SealcommsPublicRuntimeConfig
  }
  interface RuntimeConfig {
    sealcomms: SealcommsPrivateRuntimeConfig
  }
}

const SW_DEFAULT_PATH = '/sealcomms-download-sw.js'

function objectOption<T extends object>(v: boolean | T | undefined): T & { enabled?: boolean } {
  if (v === false) return { enabled: false } as T & { enabled?: boolean }
  if (v === true || v === undefined) return {} as T
  return v as T & { enabled?: boolean }
}

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: '@santosalan/sealcomms-nuxt',
    configKey: 'sealcomms',
    compatibility: { nuxt: '>=3.12.0' },
  },
  defaults: nuxt => ({
    apiBase: '',
    pinnedSigningKeys: process.env.SEALCOMMS_PINNED_SIGNING_KEYS ?? '',
    allowRuntimePins: false,
    publishedExclusions: process.env.SEALCOMMS_PUBLISHED_EXCLUSIONS ?? [],
    dev: nuxt.options.dev,
    bindingStorage: 'auto',
    storage: 'local',
    storageKey: 'sealcomms.session',
    credentials: '',
    endpoints: {},
    handshakeRoutes: [],
    loginRoutes: [],
    excludedRoutes: [],
    loginPath: '/login',
    autoStart: true,
    ssr: 'throw',
    notifyConsole: true,
    i18n: true,
    messages: {},
    serviceWorker: true,
    bff: true,
  }),
  setup(options, nuxt) {
    const logger = useLogger('sealcomms')
    const resolver = createResolver(import.meta.url)
    const bff = objectOption(options.bff)
    const sw = objectOption(options.serviceWorker)
    const bffEnabled = bff.enabled !== false
    const prefix = joinPath(bff.prefix || '/api')
    const swEnabled = sw.enabled !== false
    const swPath = joinPath(sw.path || SW_DEFAULT_PATH)

    let dev = options.dev === true
    if (dev && !nuxt.options.dev) {
      logger.warn('`sealcomms.dev` is ignored in production builds')
      dev = false
    }
    if (bff.secret && !nuxt.options.dev && !nuxt.options._prepare && !process.env.VITEST) {
      logger.warn('the BFF secret is set in nuxt.config; prefer NUXT_SEALCOMMS_BFF_SECRET in the environment')
    }

    const publicConfig: SealcommsPublicRuntimeConfig = {
      apiBase: options.apiBase ?? '',
      ...(options.allowRuntimePins === true ? { runtimePinnedSigningKeys: '' } : {}),
      dev,
      bindingStorage: options.bindingStorage ?? 'auto',
      storage: options.storage ?? 'local',
      storageKey: options.storageKey ?? 'sealcomms.session',
      credentials: options.credentials ?? '',
      endpoints: { ...DEFAULT_ENDPOINT_PATHS, ...(options.endpoints ?? {}) },
      handshakeRoutes: options.handshakeRoutes ?? [],
      loginRoutes: options.loginRoutes ?? [],
      excludedRoutes: options.excludedRoutes ?? [],
      loginPath: options.loginPath ?? '/login',
      autoStart: options.autoStart !== false,
      ssr: options.ssr === 'skip' ? 'skip' : 'throw',
      notifyConsole: options.notifyConsole !== false,
      i18n: options.i18n !== false,
      messages: options.messages ?? {},
      serviceWorker: { enabled: swEnabled, path: swPath },
      bffPrefix: prefix,
    }
    const privateConfig: SealcommsPrivateRuntimeConfig = {
      bffEnabled,
      bffPrefix: prefix,
      bffClientId: bff.clientId ?? '',
      bffSecret: bff.secret ?? '',
      upstream: bff.upstream ?? '',
      trustForwardedHeaders: bff.trustForwardedHeaders === true,
      trustedProxies: bff.trustedProxies ?? [],
    }
    for (const [name, list] of [['handshakeRoutes', options.handshakeRoutes], ['loginRoutes', options.loginRoutes], ['excludedRoutes', options.excludedRoutes], ['publishedExclusions', options.publishedExclusions]] as const) {
      const bad = invalidPathPatterns(toList(list))
      if (bad.length) throw new Error(`[sealcomms] ${name} accepts path patterns starting with "/" (* = one segment, ** = any depth): ${bad.join(', ')}`)
    }
    // Lists are relative to the API base path (spec 4.7); warn about the old browser-absolute form.
    const buildBase = resolveApiBase({ apiBase: options.apiBase ?? '', bffPrefix: prefix }, nuxt.options.app.baseURL || '/')
    for (const [name, list] of [['handshakeRoutes', options.handshakeRoutes], ['loginRoutes', options.loginRoutes], ['excludedRoutes', options.excludedRoutes], ['publishedExclusions', options.publishedExclusions]] as const) {
      const odd = absoluteLookingPatterns(toList(list), /^[a-z][a-z0-9+.-]*:/i.test(buildBase) ? new URL(buildBase).pathname : buildBase)
      if (odd.length) logger.warn(`${name} patterns are relative to the API base path (${buildBase}); these start with it and will not match as intended: ${odd.join(', ')}`)
    }
    const pins = toList(options.pinnedSigningKeys)
    if (pins.length === 0 && !dev && !nuxt.options._prepare) logger.warn('no pinned signing keys: the client stays unavailable (set sealcomms.pinnedSigningKeys or SEALCOMMS_PINNED_SIGNING_KEYS at build time)')
    if (options.allowRuntimePins === true) logger.warn('allowRuntimePins is on: pins can be changed at start, which voids the BFF-compromise guarantee (spec 2.4)')
    const published = toList(options.publishedExclusions)
    const pinsTemplate = addTemplate({
      filename: 'sealcomms/pins.mjs',
      getContents: () => `export const pinnedSigningKeys = ${JSON.stringify(pins)}\nexport const allowRuntimePins = ${options.allowRuntimePins === true}\nexport const publishedExclusions = ${JSON.stringify(published)}\n`,
    })
    nuxt.options.alias['#sealcomms/pins'] = pinsTemplate.dst
    addTemplate({
      filename: 'sealcomms/pins.d.mts',
      getContents: () => 'export declare const pinnedSigningKeys: string[]\nexport declare const allowRuntimePins: boolean\nexport declare const publishedExclusions: string[]\n',
    })

    const runtimeConfig = nuxt.options.runtimeConfig as Record<string, unknown> & { public: Record<string, unknown> }
    runtimeConfig.public.sealcomms = defu(runtimeConfig.public.sealcomms as object | undefined, publicConfig)
    runtimeConfig.sealcomms = defu(runtimeConfig.sealcomms as object | undefined, privateConfig)

    nuxt.options.build.transpile.push(resolver.resolve('./runtime'))
    nuxt.options.vite.optimizeDeps = defu(nuxt.options.vite.optimizeDeps, { include: ['@santosalan/sealcomms'] })
    nuxt.options.optimization.keyedComposables.push({ name: 'useSealcommsFetch', argumentLength: 3 } as never)

    addPlugin({ src: resolver.resolve('./runtime/plugin.client'), mode: 'client' })
    addPlugin({ src: resolver.resolve('./runtime/plugin.server'), mode: 'server' })
    addImports([
      { name: 'useSealcomms', from: resolver.resolve('./runtime/composables/useSealcomms') },
      { name: 'useSealcommsFetch', from: resolver.resolve('./runtime/composables/useSealcomms') },
      { name: 'createSealcommsAxiosAdapter', from: resolver.resolve('./runtime/axios') },
      { name: 'sealcommsErrorOf', from: resolver.resolve('./runtime/shared') },
    ])

    const serverUtils = resolver.resolve('./runtime/server/utils/sealcomms')
    addServerImports(['useSealcommsSigner', 'signSealcommsRequest', 'forwardSealcommsRequest', 'sealcommsBffSettings', 'sealcommsPeer'].map(name => ({ name, from: serverUtils })))

    addServerPlugin(resolver.resolve('./runtime/server/marker-guard'))
    if (bffEnabled) {
      addServerPlugin(resolver.resolve('./runtime/server/plugin'))
      addServerHandler({ route: `${prefix}/**`, handler: resolver.resolve('./runtime/server/handler') })
    }

    if (swEnabled) {
      let script: string | null = null
      try {
        const file = createRequire(import.meta.url).resolve('@santosalan/sealcomms/sealcomms-download-sw.js')
        if (existsSync(file)) script = readFileSync(file, 'utf8')
      }
      catch {
        script = null
      }
      if (script === null) {
        logger.warn('download service worker script not found in @santosalan/sealcomms; downloads stay in memory')
        publicConfig.serviceWorker.enabled = false
        ;(runtimeConfig.public.sealcomms as SealcommsPublicRuntimeConfig).serviceWorker.enabled = false
      }
      else {
        const content = script
        nuxt.hook('nitro:config', (nitro) => {
          nitro.virtual ||= {}
          nitro.virtual['#sealcomms-download-sw'] = () => `export default ${JSON.stringify(content)}`
        })
        addServerHandler({ route: swPath, handler: resolver.resolve('./runtime/server/sw') })
        addServerHandler({ route: `${DOWNLOAD_SW_SCOPE}**`, handler: resolver.resolve('./runtime/server/download-fallback') })
      }
    }
  },
})
