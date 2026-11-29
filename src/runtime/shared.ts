// Helpers shared by the client plugin, the SSR plugin and the server handlers. No crypto, no storage.
import { SealcommsError, type EndpointPaths, type MessageKey } from '@santosalan/sealcomms'
import { basePathOf, isValidPattern, normalizePath, PathPatternList, plainAllowed, relativeToBase } from '@santosalan/sealcomms/core'

export const DOWNLOAD_SW_SCOPE = '/__sealcomms-download/'

export const DEFAULT_ENDPOINT_PATHS: EndpointPaths = {
  details: '/sealcomms/details',
  handshake: '/sealcomms/handshake',
  clientIncidents: '/sealcomms/client-incidents',
  incidents: '/sealcomms/incidents',
}

export type BindingStorageOption = 'auto' | 'wrapped' | 'plain'
export type SsrMode = 'throw' | 'skip'

export interface SealcommsPublicRuntimeConfig {
  /** Base URL the browser calls. Empty: the BFF prefix under `app.baseURL`. */
  apiBase: string
  /** Only with `allowRuntimePins` at build time: pins read at start (voids the guarantee of 2.4). */
  runtimePinnedSigningKeys?: string | string[]
  /** Honoured only in development builds. */
  dev: boolean
  bindingStorage: BindingStorageOption
  /** Web storage that holds the session record: `local` or `session`. */
  storage: 'local' | 'session'
  storageKey: string
  /** Credentials mode for the mechanism's own calls; empty keeps the fetch default. */
  credentials: '' | 'omit' | 'same-origin' | 'include'
  endpoints: EndpointPaths
  handshakeRoutes: string | string[]
  /** Empty: same as `handshakeRoutes`. */
  loginRoutes: string | string[]
  excludedRoutes: string | string[]
  /** Page the user is sent to when the session ends; empty disables the redirect. */
  loginPath: string
  autoStart: boolean
  ssr: SsrMode
  notifyConsole: boolean
  i18n: boolean
  messages: Partial<Record<MessageKey, string>>
  serviceWorker: { enabled: boolean, path: string }
  bffPrefix: string
}

export interface SealcommsPrivateRuntimeConfig {
  bffEnabled: boolean
  bffPrefix: string
  bffClientId: string
  bffSecret: string
  /** API base URL the BFF forwards to (absolute, or a path served by this Nitro app). */
  upstream: string
  /** Read `x-forwarded-*` at all; only from peers listed in `trustedProxies`. */
  trustForwardedHeaders: boolean
  /** IPs/CIDRs of this server's own front proxies. */
  trustedProxies: string | string[]
}

/** Accepts a list, a JSON array string or a comma-separated string (environment values). */
export function toList(value: unknown): string[] {
  let items: unknown[] = []
  if (Array.isArray(value)) items = value
  else if (typeof value === 'string') {
    const s = value.trim()
    if (s.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(s)
        items = Array.isArray(parsed) ? parsed : []
      }
      catch {
        items = []
      }
    }
    else items = s.split(',')
  }
  return items.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(v => v !== '')
}

export function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    if (['1', 'true', 'yes', 'on'].includes(v)) return true
    if (['0', 'false', 'no', 'off', ''].includes(v)) return false
  }
  if (typeof value === 'number') return value !== 0
  return fallback
}

export function joinPath(...parts: string[]): string {
  const joined = parts.filter(p => p !== '').join('/').replace(/\/{2,}/g, '/')
  const withSlash = joined.startsWith('/') ? joined : `/${joined}`
  return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash
}

function isAbsoluteUrl(s: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(s)
}

/** The base the browser client uses: `apiBase`, or the BFF prefix under the app base URL. */
export function resolveApiBase(config: Pick<SealcommsPublicRuntimeConfig, 'apiBase' | 'bffPrefix'>, appBaseURL = '/'): string {
  const base = (config.apiBase ?? '').trim()
  if (base !== '') return isAbsoluteUrl(base) ? base : joinPath(base.startsWith('/') ? base : joinPath(appBaseURL, base))
  return joinPath(appBaseURL, config.bffPrefix || '/api')
}

export function endpointPaths(config: Partial<EndpointPaths> | undefined): EndpointPaths {
  const out = { ...DEFAULT_ENDPOINT_PATHS }
  for (const k of Object.keys(out) as Array<keyof EndpointPaths>) {
    const v = config?.[k]
    if (typeof v === 'string' && v.trim() !== '') out[k] = v.trim()
  }
  return out
}

/** Path patterns of 4.6 (`*` one segment, `**` any depth); throws on invalid or non-path patterns. */
export function pathPatterns(patterns: readonly string[], what = 'route list'): PathPatternList {
  return new PathPatternList(patterns, what)
}

/** Validates a client route list at build time; returns the problems found. */
export function invalidPathPatterns(patterns: readonly string[]): string[] {
  return patterns.filter(p => !p.startsWith('/') || !isValidPattern(p))
}

/**
 * Client semantics of 4.7 for local lists: patterns are relative to the base path. The base is stripped
 * on a segment boundary; a path outside the base never matches.
 */
export function matchesRoute(pathname: string, list: PathPatternList | readonly string[], basePath: string): boolean {
  const patterns = Array.isArray(list) ? pathPatterns(list as readonly string[]) : list as PathPatternList
  if (patterns.empty) return false
  const rel = relativeToBase(normalizePath(pathname), basePathOf(basePath))
  return rel !== null && patterns.matches(rel)
}

/** Patterns that repeat the base path (`/api/public/*` with base `/api`): written in the old absolute form. */
export function absoluteLookingPatterns(patterns: readonly string[], basePath: string): string[] {
  const base = basePathOf(basePath)
  if (base === '') return []
  return patterns.filter(p => p === base || p.startsWith(`${base}/`))
}

export interface RouteClassifier {
  base: URL
  endpoints: EndpointPaths
  /** Relative to the API base path (4.7). */
  excludedRoutes: readonly string[]
  /** Build-time copy of the API's published exclusions, relative to the API base path (4.7). */
  publishedExclusions?: readonly string[]
}

/** Resolves a request target exactly like the client: relative paths are joined to the API base. */
export function resolveTarget(input: string, base: URL): URL {
  if (isAbsoluteUrl(input)) return new URL(input)
  return new URL(`${base.href.replace(/\/+$/, '')}/${input.replace(/^\/+/, '')}`)
}

/**
 * True when a request to `url` may not go out in plain from the server (N7): it targets the API and is
 * not a mechanism endpoint, unless `plainAllowed` of sealcomms-js (the browser client's own rule) accepts
 * it against the local `excludedRoutes` and the build-time `publishedExclusions`, both relative to the
 * API base path. Without published exclusions nothing on the API is plain.
 */
export function isProtected(url: URL, c: RouteClassifier): boolean {
  if (url.origin !== c.base.origin) return false
  const endpointSet = new Set(Object.values(c.endpoints).map(p => resolveTarget(p, c.base).pathname))
  if (endpointSet.has(url.pathname)) return false
  return !plainAllowed({ local: c.excludedRoutes, published: c.publishedExclusions ?? [], path: normalizePath(url.pathname), apiBase: c.base })
}

/** The SealcommsError behind an error thrown by `$sealcommsFetch` (ofetch wraps it), or null. */
export function sealcommsErrorOf(e: unknown): SealcommsError | null {
  let cur: unknown = e
  for (let i = 0; i < 4 && cur; i++) {
    if (cur instanceof SealcommsError) return cur
    if (typeof cur === 'object' && cur !== null && (cur as { name?: unknown }).name === 'SealcommsError' && typeof (cur as { code?: unknown }).code === 'string') {
      return cur as SealcommsError
    }
    cur = (cur as { cause?: unknown }).cause
  }
  return null
}

export function ssrRefusal(path: string): SealcommsError {
  return new SealcommsError('unavailable', {
    message: `sealcomms: protected request ${path} is not sent during server-side rendering; run it on the client (server: false)`,
    messageKey: 'sealcomms.unavailable',
  })
}
