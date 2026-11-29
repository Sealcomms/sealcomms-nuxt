// Server utils auto-imported in Nitro: for hosts that keep their own proxy, or add routes of their own.
import type { H3Event } from 'h3'
import type { BffSigner, ForwardedInfo, PrepareResult } from '@santosalan/sealcomms/bff'
import { getRequestHost, getRequestIP, getRequestProtocol, getRequestURL, readRawBody, toWebRequest } from 'h3'
import { useNitroApp, useRuntimeConfig } from 'nitropack/runtime'
import { consumeMarker, INTERNAL_HEADER, stripMarker } from '../../internal'
import { handleBffRequest, signerFor, signRequest, type BffSettings, type PeerInfo } from '../bff'
import { endpointPaths, joinPath, toBool, toList, type SealcommsPrivateRuntimeConfig, type SealcommsPublicRuntimeConfig } from '../../shared'

export interface SealcommsBffRequestContext {
  event: H3Event
  /** Headers of the API request; add authentication here (never log them). */
  headers: Headers
  request: Request
  apiUrl: string
}

declare module 'nitropack/types' {
  interface NitroRuntimeHooks {
    /** Before the BFF calls the API: adjust the API request headers. */
    'sealcomms:bff:request': (ctx: SealcommsBffRequestContext) => void | Promise<void>
  }
}

export function sealcommsBffSettings(event?: H3Event): BffSettings & { prefix: string, enabled: boolean } {
  const config = useRuntimeConfig(event)
  const priv = (config.sealcomms ?? {}) as Partial<SealcommsPrivateRuntimeConfig>
  const pub = ((config.public as Record<string, unknown>)?.sealcomms ?? {}) as Partial<SealcommsPublicRuntimeConfig>
  return {
    enabled: priv.bffEnabled !== false,
    prefix: priv.bffPrefix || '/api',
    clientId: String(priv.bffClientId ?? ''),
    secret: String(priv.bffSecret ?? ''),
    upstream: String(priv.upstream ?? ''),
    trustForwardedHeaders: toBool(priv.trustForwardedHeaders),
    trustedProxies: toList(priv.trustedProxies),
    endpoints: endpointPaths(pub.endpoints),
    excludedRoutes: toList(pub.excludedRoutes),
  }
}

/** Host, scheme and IP of the connection itself (forwarded headers ignored). */
export function sealcommsPeer(event: H3Event): PeerInfo {
  const peer: PeerInfo = {}
  const host = getRequestHost(event, { xForwardedHost: false })
  if (host) peer.host = host
  peer.proto = getRequestProtocol(event, { xForwardedProto: false })
  const ip = getRequestIP(event, { xForwardedFor: false })
  if (ip) peer.ip = ip
  return peer
}

/** The route signer built from `NUXT_SEALCOMMS_BFF_CLIENT_ID` / `NUXT_SEALCOMMS_BFF_SECRET`. */
export function useSealcommsSigner(event?: H3Event): BffSigner {
  return signerFor(sealcommsBffSettings(event))
}

function appBase(event: H3Event): string {
  return useRuntimeConfig(event).app?.baseURL || '/'
}

/**
 * Headers for the API request that carries this browser request: browser route headers stripped,
 * route signed when a sealed payload is present, forwarded host/proto/IP set. On failure, `response`
 * is the clear mechanism error to send back (503 misconfigured, 400 invalid_payload).
 * JSON bodies are read (and returned as `body`) to find the nonce; other bodies are left unread.
 */
export async function signSealcommsRequest(
  event: H3Event,
  options: { apiUrl: string | URL, apiMethod?: string, body?: string | Uint8Array | null, excluded?: boolean },
): Promise<PrepareResult & { body?: Uint8Array | string | null }> {
  const settings = sealcommsBffSettings(event)
  const method = event.method.toUpperCase()
  let body = options.body
  const ct = (event.headers.get('content-type') ?? '').toLowerCase()
  if (body === undefined && method !== 'GET' && method !== 'HEAD' && ct.includes('json') && !event.headers.has('x-sealcomms-proof')) {
    const raw = await readRawBody(event, false)
    body = raw ? new Uint8Array(raw) : null
  }
  const request = new Request(getRequestURL(event).href, { method, headers: stripMarker(new Headers(event.headers)) })
  const result = signRequest(settings, {
    request,
    browserPath: getRequestURL(event).pathname,
    apiUrl: options.apiUrl,
    apiMethod: options.apiMethod,
    body: body ?? null,
    peer: sealcommsPeer(event),
    excluded: options.excluded,
  })
  return body === undefined ? result : { ...result, body }
}

/**
 * Forwards the current request to `apiPath` under the configured upstream, with the same rules as the
 * built-in BFF handler (useful when the handler is disabled and routes are mapped by hand).
 */
export async function forwardSealcommsRequest(event: H3Event, options: { apiPath: string, upstream?: string, fetch?: typeof fetch }): Promise<Response> {
  const settings = sealcommsBffSettings(event)
  const nitro = useNitroApp()
  const url = getRequestURL(event)
  let request = toWebRequest(event)
  let trustedForwarded: ForwardedInfo | undefined
  if (request.headers.has(INTERNAL_HEADER)) {
    const headers = new Headers(request.headers)
    const seen = {
      for: headers.get('x-forwarded-for') ?? undefined,
      host: headers.get('x-forwarded-host') ?? undefined,
      proto: headers.get('x-forwarded-proto') ?? undefined,
    }
    const vouched = consumeMarker(headers.get(INTERNAL_HEADER), seen)
    stripMarker(headers)
    if (vouched) {
      trustedForwarded = {}
      if (vouched.for) trustedForwarded.for = vouched.for
      if (vouched.host) trustedForwarded.host = vouched.host
      if (vouched.proto) trustedForwarded.proto = vouched.proto
    }
    const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers, redirect: 'manual' }
    if (request.body && request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body
      init.duplex = 'half'
    }
    request = new Request(request.url, init)
  }
  return handleBffRequest(
    { ...settings, upstream: options.upstream ?? settings.upstream },
    {
      request,
      ...(trustedForwarded ? { trustedForwarded } : {}),
      apiPath: options.apiPath,
      browserPath: url.pathname,
      peer: sealcommsPeer(event),
      fetch: options.fetch,
      localFetch: (path, init) => nitro.localFetch(path, init as never) as Promise<Response>,
      transformHeaders: (headers, request, apiUrl) => nitro.hooks.callHook('sealcomms:bff:request', { event, headers, request, apiUrl }),
    },
  )
}

/** Built-in handler body: the path after `app.baseURL` + prefix goes to the upstream. */
export function sealcommsBffApiPath(event: H3Event): string | null {
  const settings = sealcommsBffSettings(event)
  const full = joinPath(appBase(event), settings.prefix)
  const path = getRequestURL(event).pathname
  if (path !== full && !path.startsWith(`${full}/`)) return null
  return path.slice(full.length) || '/'
}
