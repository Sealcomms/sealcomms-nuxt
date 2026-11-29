import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { addImports, addPlugin, addServerHandler, addServerImports, addTypeTemplate, createResolver, defineNuxtModule, useLogger } from '@nuxt/kit'
import { defu } from 'defu'
import type { EndpointPaths, MessageKey } from '@santosalan/sealcomms'
import {
  DEFAULT_ENDPOINT_PATHS,
  DOWNLOAD_SW_SCOPE,
  joinPath,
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
  /** Pinned Ed25519 public keys (comma-separated or list). Env: NUXT_PUBLIC_SEALCOMMS_PINNED_SIGNING_KEYS. */
  pinnedSigningKeys?: string | string[]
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
    /** Trust x-forwarded-* from a front proxy. Env: NUXT_SEALCOMMS_TRUST_FORWARDED_HEADERS. Default false. */
    trustForwardedHeaders?: boolean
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
    pinnedSigningKeys: '',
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
    if (bff.secret && !nuxt.options.dev) {
      logger.warn('the BFF secret is set in nuxt.config; prefer NUXT_SEALCOMMS_BFF_SECRET in the environment')
    }

    const publicConfig: SealcommsPublicRuntimeConfig = {
      apiBase: options.apiBase ?? '',
      pinnedSigningKeys: options.pinnedSigningKeys ?? '',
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
    }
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

    if (bffEnabled) {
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

    addTypeTemplate({
      filename: 'types/sealcomms.d.ts',
      getContents: () => `import type { SealcommsHooks } from ${JSON.stringify(resolver.resolve('./runtime/types'))}
import type { H3Event } from 'h3'

interface SealcommsBffRequestContext {
  event: H3Event
  /** Headers of the API request; add authentication here (never log them). */
  headers: Headers
  request: Request
  apiUrl: string
}

declare module '#app' {
  interface RuntimeNuxtHooks extends SealcommsHooks {}
}

declare module 'nitropack' {
  interface NitroRuntimeHooks {
    'sealcomms:bff:request': (ctx: SealcommsBffRequestContext) => void | Promise<void>
  }
}

declare module 'nitropack/types' {
  interface NitroRuntimeHooks {
    'sealcomms:bff:request': (ctx: SealcommsBffRequestContext) => void | Promise<void>
  }
}

export {}
`,
    }, { nitro: true, nuxt: true })
  },
})
