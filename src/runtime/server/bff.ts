// Framework-free BFF core (section 10) over standard Request / Response, used by the Nitro handler
// and the server utils. Sealed bodies are forwarded byte for byte; nothing secret is logged.
import {
  createBffSigner,
  forwardRequest,
  mechanismErrorResponse,
  prepareApiHeaders,
  proxyMechanismEndpoint,
  type BffSigner,
  forwardedFrom,
  type ForwardedInfo,
  type ForwardedTrust,
  type PrepareResult,
} from '@santosalan/sealcomms/bff'
import { isTrusted, parseTrustedProxies } from '@santosalan/sealcomms/core'
import type { EndpointPaths } from '@santosalan/sealcomms'
import { endpointPaths, joinPath, matchesRoute } from '../shared'
import { stripMarker } from '../internal'

const LOCAL_ORIGIN = 'http://sealcomms-upstream.local'

export interface BffSettings {
  clientId: string
  secret: string
  /** API base URL: absolute, or a path served by the same Nitro app (then `localFetch` is used). */
  upstream: string
  trustForwardedHeaders: boolean
  /** IPs/CIDRs of this server's own front proxies (comma-separated or list). */
  trustedProxies?: string | readonly string[]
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
  /** Forwarding values already established for the user (same-process SSR request). */
  trustedForwarded?: ForwardedInfo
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

/** True when forwarded headers are read for this peer: the option is on and the peer is a listed proxy. */
export function peerIsTrusted(settings: Pick<BffSettings, 'trustForwardedHeaders' | 'trustedProxies'>, peer: PeerInfo): boolean {
  if (!settings.trustForwardedHeaders || !peer.ip) return false
  return isTrusted(peer.ip, parseTrustedProxies(settings.trustedProxies as string[] | string | undefined))
}

/**
 * Trust rule of 10.5 / 13.3 for the core helpers. Untrusted peers get the connection's own host and
 * scheme explicitly (framework URLs may already reflect forwarded headers); the peer is always
 * appended to `x-forwarded-for`.
 */
export function forwardingFor(settings: Pick<BffSettings, 'trustForwardedHeaders' | 'trustedProxies'>, peer: PeerInfo): { trust: ForwardedTrust, forwarded?: ForwardedInfo } {
  const trust: ForwardedTrust = { trustForwardedHeaders: settings.trustForwardedHeaders, trustedProxies: settings.trustedProxies as string[] | string | undefined, peer: peer.ip }
  if (peerIsTrusted(settings, peer)) return { trust }
  const forwarded: ForwardedInfo = {}
  if (peer.host) forwarded.host = peer.host
  if (peer.proto) forwarded.proto = peer.proto
  return { trust, forwarded }
}

/** The forwarded values the API will see for this request (exposed for diagnostics and tests). */
export function forwardedInfo(request: Request, settings: Pick<BffSettings, 'trustForwardedHeaders' | 'trustedProxies'>, peer: PeerInfo): ForwardedInfo {
  const f = forwardingFor(settings, peer)
  return forwardedFrom(request, f.forwarded, f.trust)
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

const WARN_INTERVAL_MS = 60_000
const lastWarned = new Map<string, number>()

/** Forgets the throttling state (tests). */
export function resetWarnings(): void {
  lastWarned.clear()
}

/** Logs at most once a minute per kind; never logs secrets, nonces or payloads. */
export function warnThrottled(kind: string, message: string, log: Pick<Console, 'warn'> = console, now = Date.now()): boolean {
  const last = lastWarned.get(kind) ?? -Infinity
  if (now - last < WARN_INTERVAL_MS) return false
  lastWarned.set(kind, now)
  log.warn(message)
  return true
}

/** Operator hints for BFF faults visible in the answer (the secret itself is never printed). */
function diagnose(res: Response, signer: BffSigner, log: Pick<Console, 'warn'>): void {
  const code = res.headers.get('x-sealcomms-error')
  if (code === 'misconfigured' && !signer.configured) {
    warnThrottled('misconfigured', `[sealcomms] BFF answered 503 misconfigured: ${signer.problem} (NUXT_SEALCOMMS_BFF_CLIENT_ID / NUXT_SEALCOMMS_BFF_SECRET)`, log)
  }
  else if (code === 'route_signature') {
    warnThrottled('route_signature', '[sealcomms] the API refused a route signature: NUXT_SEALCOMMS_BFF_SECRET must equal SEALCOMMS_BFF_SECRET_<ID> on the API, and the client id must be listed in SEALCOMMS_BFF_CLIENTS', log)
  }
  else if (code === 'route_not_allowed') {
    warnThrottled('route_not_allowed', '[sealcomms] the API refused a BFF route (route_not_allowed): add the browser/API mapping to bff_routes for this client on the API', log)
  }
}

function withoutMarker(request: Request): Request {
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers: stripMarker(new Headers(request.headers)), redirect: 'manual' }
  if (request.body && request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body
    init.duplex = 'half'
  }
  return new Request(request.url, init)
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
  const { trust, forwarded } = ctx.trustedForwarded ? { trust: {} as ForwardedTrust, forwarded: ctx.trustedForwarded } : forwardingFor(settings, ctx.peer)
  const request = ctx.request
  const endpoints = endpointPaths(settings.endpoints)
  const apiPath = joinPath(ctx.apiPath)
  const f = fetchFor(target, ctx)
  try {
    if (apiPath === joinPath(endpoints.details) || apiPath === joinPath(endpoints.handshake)) {
      const clean = request.headers.has('x-sealcomms-nuxt-internal') ? withoutMarker(request) : request
      return await proxyMechanismEndpoint(clean, { apiUrl: target, fetch: f, forwarded, trust })
    }
    const signer = signerFor(settings)
    const res = await forwardRequest(request, {
      signer,
      fetch: f,
      forwarded,
      trust,
      browserPath: ctx.browserPath,
      excluded: apiPath === joinPath(endpoints.clientIncidents) || isExcluded(settings, joinPath(ctx.browserPath), browserBaseOf(ctx.browserPath, ctx.apiPath)),
      target: () => ({ url: target }),
      transformHeaders: async (headers, req) => {
        stripMarker(headers)
        await ctx.transformHeaders?.(headers, req, target.href)
        stripMarker(headers)
      },
    })
    diagnose(res, signer, log)
    return res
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
export function signRequest(settings: Pick<BffSettings, 'clientId' | 'secret' | 'trustForwardedHeaders' | 'trustedProxies' | 'excludedRoutes'>, input: SignInput & { excluded?: boolean }): PrepareResult {
  const request = input.request
  const prepared = prepareApiHeaders({
    signer: signerFor(settings),
    browserMethod: input.request.method,
    browserUrl: input.browserPath,
    apiMethod: input.apiMethod,
    apiUrl: input.apiUrl,
    headers: request.headers,
    body: input.body,
    forwarded: forwardedInfo(input.request, settings, input.peer),
    excluded: input.excluded,
  })
  if (prepared.ok) stripMarker(prepared.headers)
  return prepared
}
