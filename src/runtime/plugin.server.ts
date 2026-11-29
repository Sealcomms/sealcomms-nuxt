// SSR plugin: same API as in the browser, without crypto or storage. Protected requests never go out
// in plain: they reject (`ssr: 'throw'`, default) or resolve empty (`ssr: 'skip'`).
import type { SealcommsClient, SealcommsRequestInit } from '@santosalan/sealcomms'
import { shallowRef } from 'vue'
import type { SealcommsNuxt } from './types'
import { endpointPaths, isProtected, pathPatterns, resolveApiBase, resolveTarget, ssrRefusal, toList, type SealcommsPublicRuntimeConfig } from './shared'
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
    const classifier = { base, endpoints: endpointPaths(cfg.endpoints), excludedRoutes: pathPatterns(toList(cfg.excludedRoutes), 'excludedRoutes'), publishedExclusions: pathPatterns(publishedExclusions, 'publishedExclusions') }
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
      const target = url.origin === origin ? url.pathname + url.search : url.href
      const f = ((event as { fetch?: typeof fetch } | undefined)?.fetch ?? globalThis.fetch) as typeof fetch
      return f(target, { ...rest, body: plainBody })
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
