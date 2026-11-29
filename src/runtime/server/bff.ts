// Framework-free BFF core (section 10) over standard Request / Response, used by the Nitro handler
// and the server utils. Sealed bodies are forwarded byte for byte; nothing secret is logged.
import {
  createBffSigner,
  forwardedFrom,
  forwardRequest,
  mechanismErrorResponse,
  prepareApiHeaders,
  proxyMechanismEndpoint,
  type BffSigner,
  type ForwardedInfo,
  type PrepareResult,
} from '@santosalan/sealcomms/bff'
import type { EndpointPaths } from '@santosalan/sealcomms'
import { endpointPaths, joinPath, matchesRoute } from '../shared'

const BODYLESS = new Set(['GET', 'HEAD'])
const FORWARDING_HEADERS = ['x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-for', 'x-forwarded-port', 'forwarded', 'x-real-ip']
const LOCAL_ORIGIN = 'http://sealcomms-upstream.local'

export interface BffSettings {
  clientId: string
  secret: string
  /** API base URL: absolute, or a path served by the same Nitro app (then `localFetch` is used). */
  upstream: string
  trustForwardedHeaders: boolean
  endpoints?: Partial<EndpointPaths>
  /** Browser-facing route globs outside the mechanism (same list as the client's `excludedRoutes`). */
  excludedRoutes?: readonly string[]
}

/** Values of the connection itself, used when forwarded headers are not trusted. */
export interface PeerInfo {
  host?: string
  proto?: string
  ip?: string
}

export interface BffRequestContext {
  request: Request
  /** Path after the BFF prefix, e.g. `/v1/notes` (no query). */
  apiPath: string
  /** Full path the browser called, e.g. `/api/v1/notes` (no query). */
  browserPath: string
  peer: PeerInfo
  fetch?: typeof fetch
  /** Same-app fetch for relative upstreams. */
  localFetch?: (path: string, init: RequestInit) => Promise<Response>
  transformHeaders?: (headers: Headers, request: Request, apiUrl: string) => void | Promise<void>
  logger?: Pick<Console, 'warn' | 'error'>
}

const signers = new Map<string, BffSigner>()

/** Cached signer for a client id / secret pair (falls back to the reference variable names). */
export function signerFor(settings: Pick<BffSettings, 'clientId' | 'secret'>, env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): BffSigner {
  const clientId = settings.clientId || env.SEALCOMMS_BFF_CLIENT_ID || ''
  const secret = settings.secret || env.SEALCOMMS_BFF_SECRET || ''
  const key = `${clientId}\u0000${secret}`
  let signer = signers.get(key)
  if (!signer) {
    signer = createBffSigner({ clientId, secret })
    signers.set(key, signer)
  }
  return signer
}

function isAbsolute(u: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(u)
}

/** Builds the API URL for a path after the prefix; relative upstreams get a placeholder origin. */
export function upstreamUrl(upstream: string, apiPath: string): URL | null {
  const u = upstream.trim()
  if (u === '') return null
  if (isAbsolute(u)) {
    const base = new URL(u)
    base.pathname = joinPath(base.pathname, apiPath)
    return base
  }
  return new URL(joinPath(u, apiPath), LOCAL_ORIGIN)
}

export function isLocalUpstream(url: URL): boolean {
  return url.origin === LOCAL_ORIGIN
}

/** Forwarded host/proto/IP: the front proxy's values when trusted, otherwise the connection's. */
export function forwardedInfo(request: Request, trusted: boolean, peer: PeerInfo): ForwardedInfo {
  if (trusted) {
    const f = forwardedFrom(request)
    // Lists keep their first entry (13.3).
    return {
      ...f,
      host: f.host?.split(',')[0]?.trim() || peer.host,
      proto: f.proto?.split(',')[0]?.trim() || peer.proto,
      for: f.for ?? peer.ip,
    }
  }
  const out: ForwardedInfo = {}
  if (peer.host) out.host = peer.host
  if (peer.proto) out.proto = peer.proto
  if (peer.ip) out.for = peer.ip
  return out
}

/** Copy of the request without forwarding headers (used when they are not trusted). */
export function withoutForwardingHeaders(request: Request): Request {
  const headers = new Headers(request.headers)
  for (const h of FORWARDING_HEADERS) headers.delete(h)
  const method = request.method.toUpperCase()
  const init: RequestInit & { duplex?: 'half' } = { method, headers, redirect: 'manual' }
  if (!BODYLESS.has(method) && request.body) {
    init.body = request.body
    init.duplex = 'half'
  }
  return new Request(request.url, init)
}

function fetchFor(url: URL, ctx: BffRequestContext): typeof fetch {
  if (isLocalUpstream(url)) {
    const local = ctx.localFetch
    if (!local) throw new Error('relative upstream without a local fetch')
    return ((input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      return local(u.pathname + u.search, init ?? {})
    }) as typeof fetch
  }
  return ctx.fetch ?? globalThis.fetch
}

/** The browser path of the BFF prefix: `browserPath` without its trailing `apiPath`. */
export function browserBaseOf(browserPath: string, apiPath: string): string {
  const api = joinPath(apiPath)
  if (api === '/') return joinPath(browserPath)
  return browserPath.endsWith(api) ? joinPath(browserPath.slice(0, browserPath.length - api.length)) : '/'
}

/** True when the browser path is excluded (client semantics: full path or path relative to the prefix). */
export function isExcluded(settings: Pick<BffSettings, 'excludedRoutes'>, browserPath: string, browserBase: string): boolean {
  const globs = settings.excludedRoutes ?? []
  return globs.length > 0 && matchesRoute(browserPath, globs, browserBase)
}

function badGateway(): Response {
  return new Response('Bad gateway', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
}

/** Handles one browser request addressed to the BFF prefix. */
export async function handleBffRequest(settings: BffSettings, ctx: BffRequestContext): Promise<Response> {
  const log = ctx.logger ?? console
  const target = upstreamUrl(settings.upstream, ctx.apiPath)
  if (!target) {
    log.error('[sealcomms] BFF upstream is not configured (NUXT_SEALCOMMS_UPSTREAM)')
    return mechanismErrorResponse('misconfigured')
  }
  const forwarded = forwardedInfo(ctx.request, settings.trustForwardedHeaders, ctx.peer)
  const request = settings.trustForwardedHeaders ? ctx.request : withoutForwardingHeaders(ctx.request)
  const endpoints = endpointPaths(settings.endpoints)
  const apiPath = joinPath(ctx.apiPath)
  const f = fetchFor(target, ctx)
  try {
    if (apiPath === joinPath(endpoints.details) || apiPath === joinPath(endpoints.handshake)) {
      return await proxyMechanismEndpoint(request, { apiUrl: target, fetch: f, forwarded })
    }
    const signer = signerFor(settings)
    return await forwardRequest(request, {
      signer,
      fetch: f,
      forwarded,
      browserPath: ctx.browserPath,
      excluded: apiPath === joinPath(endpoints.clientIncidents) || isExcluded(settings, joinPath(ctx.browserPath), browserBaseOf(ctx.browserPath, ctx.apiPath)),
      target: () => ({ url: target }),
      transformHeaders: async (headers, req) => {
        if (!settings.trustForwardedHeaders) {
          for (const h of ['forwarded', 'x-real-ip', 'x-forwarded-port']) headers.delete(h)
          if (!forwarded.for) headers.delete('x-forwarded-for')
        }
        await ctx.transformHeaders?.(headers, req, target.href)
      },
    })
  }
  catch {
    log.warn(`[sealcomms] BFF could not reach the upstream for ${ctx.request.method.toUpperCase()} ${ctx.browserPath}`)
    return badGateway()
  }
}

export interface SignInput {
  request: Request
  browserPath: string
  apiUrl: string | URL
  apiMethod?: string
  body?: string | Uint8Array | ArrayBuffer | null
  peer: PeerInfo
}

/** Route signing for hosts with their own proxy: API headers for one request (10.2, 10.3, 10.5). */
export function signRequest(settings: Pick<BffSettings, 'clientId' | 'secret' | 'trustForwardedHeaders' | 'excludedRoutes'>, input: SignInput & { excluded?: boolean }): PrepareResult {
  const request = settings.trustForwardedHeaders ? input.request : withoutForwardingHeaders(input.request)
  return prepareApiHeaders({
    signer: signerFor(settings),
    browserMethod: input.request.method,
    browserUrl: input.browserPath,
    apiMethod: input.apiMethod,
    apiUrl: input.apiUrl,
    headers: request.headers,
    body: input.body,
    forwarded: forwardedInfo(input.request, settings.trustForwardedHeaders, input.peer),
    excluded: input.excluded,
  })
}
