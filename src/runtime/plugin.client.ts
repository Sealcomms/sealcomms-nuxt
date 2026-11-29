// Browser plugin: creates the Sealcomms client after all plugins ran, wires i18n, notices,
// session end and the download service worker.
import {
  createSecureFetch,
  registerDownloadWorker,
  SealcommsClient,
  type MessageKey,
  type SealcommsClientOptions,
  type SealcommsRequestInit,
} from '@santosalan/sealcomms'
import { shallowRef } from 'vue'
import type { SealcommsNuxt, SealcommsSessionEndContext } from './types'
import { endpointPaths, joinPath, resolveApiBase, toBool, toList, type SealcommsPublicRuntimeConfig } from './shared'
import { allowRuntimePins, pinnedSigningKeys, publishedExclusions } from '#sealcomms/pins'
import { defineNuxtPlugin, navigateTo, useRoute, useRuntimeConfig, useState } from '#imports'

interface I18nLike {
  t: (key: string) => unknown
  te: (key: string) => boolean
}

type OfetchCreate = (defaults: object, globals: { fetch: typeof fetch }) => typeof globalThis.$fetch

// ofetch instance over a fetch-compatible function; no retries (the client retries per the spec).
function sealedOfetch(f: (input: RequestInfo | URL, init?: SealcommsRequestInit) => Promise<Response>): typeof globalThis.$fetch {
  return ($fetch.create as unknown as OfetchCreate)({ retry: 0 }, { fetch: f as typeof fetch })
}

export default defineNuxtPlugin({
  name: 'sealcomms:client',
  setup(nuxtApp) {
    const runtime = useRuntimeConfig()
    const cfg = (runtime.public.sealcomms ?? {}) as Partial<SealcommsPublicRuntimeConfig>
    const appBase = runtime.app?.baseURL || '/'
    const state = useState<SealcommsNuxt['state']['value']>('sealcomms:state', () => 'UNKNOWN')
    const hasSession = useState<boolean>('sealcomms:session', () => false)
    const client = shallowRef<SealcommsClient | null>(null)
    const devRequested = toBool(cfg.dev)
    const dev = import.meta.dev && devRequested
    if (devRequested && !import.meta.dev) console.warn('[sealcomms] dev mode is ignored outside development builds')
    const loginPath = typeof cfg.loginPath === 'string' ? cfg.loginPath : '/login'
    const swEnabled = cfg.serviceWorker?.enabled !== false && toBool(cfg.serviceWorker?.enabled, true)
    let creating: Promise<SealcommsClient> | null = null
    let worker: Promise<unknown> | null = null

    const translateHost = (key: MessageKey): string | null => {
      if (cfg.i18n === false) return null
      const i18n = (nuxtApp as unknown as { $i18n?: I18nLike }).$i18n
      if (!i18n || typeof i18n.te !== 'function') return null
      try {
        return i18n.te(key) ? String(i18n.t(key)) : null
      }
      catch {
        return null
      }
    }

    const syncSession = (c: SealcommsClient) => {
      hasSession.value = c.hasSession
      if (c.hasSession && swEnabled && !worker) {
        worker = registerDownloadWorker(c, { scriptUrl: joinPath(appBase, cfg.serviceWorker?.path || '/sealcomms-download-sw.js') }).catch(() => null)
      }
    }

    const create = async (): Promise<SealcommsClient> => {
      const loginRoutes = toList(cfg.loginRoutes)
      const credentials = cfg.credentials || undefined
      const options: SealcommsClientOptions = {
        apiBase: resolveApiBase({ apiBase: cfg.apiBase ?? '', bffPrefix: cfg.bffPrefix ?? '/api' }, appBase),
        pinnedSigningKeys,
        // Run-time pins only with the build-time opt-in, and only when some are set.
        ...(allowRuntimePins && toList(cfg.runtimePinnedSigningKeys).length ? { allowRuntimePins: true, runtimePinnedSigningKeys: toList(cfg.runtimePinnedSigningKeys) } : {}),
        dev,
        bindingStorage: cfg.bindingStorage || 'auto',
        endpoints: endpointPaths(cfg.endpoints),
        handshakeRoutes: toList(cfg.handshakeRoutes),
        ...(loginRoutes.length ? { loginRoutes } : {}),
        excludedRoutes: toList(cfg.excludedRoutes),
        // Extra condition on the verified list when a build-time copy is given.
        ...(publishedExclusions.length ? { publishedExclusions } : {}),
        storage: cfg.storage === 'session' ? window.sessionStorage : window.localStorage,
        storageKey: cfg.storageKey || 'sealcomms.session',
        ...(credentials ? { credentials } : {}),
        messages: cfg.messages ?? {},
        translate: translateHost,
        notify: (key, text) => {
          if (cfg.notifyConsole !== false) console.warn(`[sealcomms] ${text}`)
          void nuxtApp.callHook('sealcomms:notify', { key, text })
        },
        onStateChange: (s, decision) => {
          state.value = s
          void nuxtApp.callHook('sealcomms:state', { state: s, decision })
        },
        onSessionEnd: async ({ reason }) => {
          hasSession.value = false
          worker = null
          const ctx: SealcommsSessionEndContext = { reason, redirect: loginPath || false }
          await nuxtApp.callHook('sealcomms:session-end', ctx)
          if (ctx.redirect) {
            const target = ctx.redirect
            await nuxtApp.runWithContext(() => {
              if (useRoute().path === target) return
              return navigateTo(target)
            })
          }
        },
        sessionHeaders: async () => {
          const ctx = { headers: {} as Record<string, string> }
          await nuxtApp.callHook('sealcomms:session-headers', ctx)
          return ctx.headers
        },
      }
      await nuxtApp.callHook('sealcomms:client-options', options)
      const c = new SealcommsClient(options)
      client.value = c
      return c
    }

    const ensure = (): Promise<SealcommsClient> => {
      creating ??= create()
      return creating
    }

    const start = async () => {
      const c = await ensure()
      await c.start()
      syncSession(c)
      return c
    }

    const secureFetch = async (input: RequestInfo | URL, init?: SealcommsRequestInit) => {
      const c = await start()
      try {
        return await createSecureFetch(c)(input, init)
      }
      finally {
        syncSession(c)
      }
    }

    const api: SealcommsNuxt = {
      client,
      state,
      hasSession,
      ssr: false,
      fetch: secureFetch,
      $fetch: sealedOfetch(secureFetch),
      async download(input, init, options = {}) {
        const c = await start()
        const result = await c.download(input, init ?? {}, { serviceWorker: options.serviceWorker })
        syncSession(c)
        if (result.ok && result.blob && options.save !== false) {
          const url = URL.createObjectURL(result.blob)
          const a = document.createElement('a')
          a.href = url
          a.download = options.filename ?? result.name ?? 'download'
          a.rel = 'noopener'
          document.body.appendChild(a)
          a.click()
          a.remove()
          setTimeout(() => URL.revokeObjectURL(url), 30_000)
        }
        return result
      },
      async logout() {
        const c = await ensure()
        await c.logout()
        hasSession.value = false
      },
      start,
      async refresh() {
        const c = await start()
        return c.refreshDetails()
      },
      translate: (key) => client.value?.translate(key) ?? translateHost(key) ?? cfg.messages?.[key] ?? key,
    }

    if (cfg.autoStart !== false) {
      nuxtApp.hook('app:mounted', () => {
        start().catch(e => console.warn('[sealcomms] start failed', e))
      })
    }

    return { provide: { sealcomms: api, sealcommsFetch: api.$fetch } }
  },
})
