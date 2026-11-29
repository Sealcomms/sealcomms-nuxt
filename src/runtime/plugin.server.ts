// SSR plugin: same API as in the browser, without crypto or storage. Protected requests never go out
// in plain: they reject (`ssr: 'throw'`, default) or resolve empty (`ssr: 'skip'`).
import type { SealcommsClient, SealcommsRequestInit } from '@santosalan/sealcomms'
import { shallowRef } from 'vue'
import type { SealcommsNuxt } from './types'
import { endpointPaths, isProtected, resolveApiBase, resolveTarget, ssrRefusal, toBool, toList, type SealcommsPrivateRuntimeConfig, type SealcommsPublicRuntimeConfig } from './shared'
import { forwardedFrom, type ForwardedInfo } from '@santosalan/sealcomms/bff'
import { INTERNAL_HEADER, issueMarker } from './internal'
import { publishedExclusions } from '#sealcomms/pins'
import { defineNuxtPlugin, useRequestEvent, useRequestURL, useRuntimeConfig, useState } from '#imports'

type OfetchCreate = (defaults: object, globals: { fetch: typeof fetch }) => typeof globalThis.$fetch

// ofetch instance over a fetch-compatible function; no retries (the client retries per the spec).
function sealedOfetch(f: (input: RequestInfo | URL, init?: SealcommsRequestInit) => Promise<Response>): typeof globalThis.$fetch {
  return ($fetch.create as unknown as OfetchCreate)({ retry: 0 }, { fetch: f as typeof fetch })
}

export default defineNuxtPlugin({
  name: 'sealcomms:server',
  setup() {
    const runtime = useRuntimeConfig()
    const cfg = (runtime.public.sealcomms ?? {}) as Partial<SealcommsPublicRuntimeConfig>
    const event = useRequestEvent()
    const origin = useRequestURL().origin
    const apiBase = resolveApiBase({ apiBase: cfg.apiBase ?? '', bffPrefix: cfg.bffPrefix ?? '/api' }, runtime.app?.baseURL || '/')
    const base = new URL(apiBase, origin)
    const classifier = { base, endpoints: endpointPaths(cfg.endpoints), excludedRoutes: toList(cfg.excludedRoutes), publishedExclusions }
    const priv = ((runtime as Record<string, unknown>).sealcomms ?? {}) as Partial<SealcommsPrivateRuntimeConfig>

    // The browser user as the API must see it (F4, section 10): the socket peer of this server, or the
    // chain of a trusted front proxy. Host and scheme follow the same trust rule.
    let user: ForwardedInfo | null = null
    const userForwarding = (): ForwardedInfo => {
      if (user) return user
      const req = (event as { node?: { req?: unknown } } | undefined)?.node?.req as { headers?: Record<string, string | string[] | undefined>, socket?: { remoteAddress?: string, encrypted?: boolean } } | undefined
      const headers = new Headers()
      for (const [k, v] of Object.entries(req?.headers ?? {})) if (typeof v === 'string') headers.set(k, v)
      const host = headers.get('host') ?? new URL(origin).host
      const incoming = new Request(`${req?.socket?.encrypted ? 'https' : 'http'}://${host}/`, { headers })
      user = forwardedFrom(incoming, {}, { trustForwardedHeaders: toBool(priv.trustForwardedHeaders), trustedProxies: toList(priv.trustedProxies), peer: req?.socket?.remoteAddress })
      return user
    }

    const state = useState<SealcommsNuxt['state']['value']>('sealcomms:state', () => 'UNKNOWN')
    const hasSession = useState<boolean>('sealcomms:session', () => false)

    const ssrFetch = async (input: RequestInfo | URL, init: SealcommsRequestInit = {}): Promise<Response> => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const url = resolveTarget(raw, base)
      if (isProtected(url, classifier)) {
        if (cfg.ssr === 'skip') return new Response(null, { status: 204, headers: { 'x-sealcomms-ssr': 'skipped' } })
        throw ssrRefusal(url.pathname)
      }
      const { query, body, ...rest } = init
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          if (v === undefined || v === null) continue
          for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(item))
        }
      }
      const plainBody = body !== null && body !== undefined && typeof body === 'object' && !(body instanceof Blob) && !(body instanceof FormData)
        && !(body instanceof URLSearchParams) && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body) && !(body instanceof ReadableStream)
        ? JSON.stringify(body)
        : body as BodyInit | null | undefined
      const local = url.origin === origin
      const target = local ? url.pathname + url.search : url.href
      const headers = new Headers(rest.headers as HeadersInit | undefined)
      if (url.origin === base.origin) {
        const f = userForwarding()
        for (const h of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'x-real-ip']) headers.delete(h)
        if (f.for) headers.set('x-forwarded-for', f.for)
        if (f.host) headers.set('x-forwarded-host', f.host)
        if (f.proto) headers.set('x-forwarded-proto', f.proto)
        // Same-process BFF: lets it take these values instead of its own (empty) peer.
        if (local) headers.set(INTERNAL_HEADER, issueMarker({ for: f.for, host: f.host, proto: f.proto }))
      }
      const f = ((event as { fetch?: typeof fetch } | undefined)?.fetch ?? globalThis.fetch) as typeof fetch
      // A plain object: Nitro's event fetch spreads init.headers, which drops a Headers instance.
      return f(target, { ...rest, headers: Object.fromEntries(headers.entries()), body: plainBody })
    }

    const api: SealcommsNuxt = {
      client: shallowRef<SealcommsClient | null>(null),
      state,
      hasSession,
      ssr: true,
      fetch: ssrFetch,
      $fetch: sealedOfetch(ssrFetch),
      download: async input => Promise.reject(ssrRefusal(String(input))),
      logout: async () => undefined,
      start: async () => null,
      refresh: async () => null,
      translate: key => cfg.messages?.[key] ?? key,
    }
    return { provide: { sealcomms: api, sealcommsFetch: api.$fetch } }
  },
})
