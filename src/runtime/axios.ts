// axios adapter over a fetch-compatible function (the sealed fetch). Interceptors cannot change the
// transport, so Sealcomms plugs into axios as an adapter. No axios import: works with any axios 1.x.
import type { SecureFetch } from '@santosalan/sealcomms'

interface AxiosLikeConfig {
  url?: string
  baseURL?: string
  method?: string
  headers?: Record<string, unknown> | { toJSON?: () => Record<string, unknown> }
  params?: Record<string, unknown> | URLSearchParams
  data?: unknown
  responseType?: string
  signal?: AbortSignal
  withCredentials?: boolean
  validateStatus?: ((status: number) => boolean) | null
}

export interface AxiosLikeResponse {
  data: unknown
  status: number
  statusText: string
  headers: Record<string, string>
  config: AxiosLikeConfig
  request: null
}

function flatHeaders(h: AxiosLikeConfig['headers']): Record<string, string> {
  const src = h && typeof (h as { toJSON?: unknown }).toJSON === 'function' ? (h as { toJSON: () => Record<string, unknown> }).toJSON() : (h ?? {}) as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || v === null || v === false || typeof v === 'object' || typeof v === 'function') continue
    out[k] = String(v)
  }
  return out
}

function buildUrl(config: AxiosLikeConfig): string {
  const raw = config.url ?? ''
  let url = config.baseURL && !/^[a-z][a-z0-9+.-]*:/i.test(raw) ? `${config.baseURL.replace(/\/+$/, '')}/${raw.replace(/^\/+/, '')}` : raw
  const params = config.params instanceof URLSearchParams ? config.params : null
  const search = params ?? new URLSearchParams()
  if (!params && config.params) {
    for (const [k, v] of Object.entries(config.params)) {
      if (v === undefined || v === null) continue
      for (const item of Array.isArray(v) ? v : [v]) search.append(k, item instanceof Date ? item.toISOString() : String(item))
    }
  }
  const qs = search.toString()
  if (qs) url += (url.includes('?') ? '&' : '?') + qs
  return url
}

/**
 * `axios.create({ adapter: createSealcommsAxiosAdapter(useSealcomms().fetch) })`.
 * Set `baseURL` to a path relative to the Sealcomms `apiBase` (or leave it empty); the sealed fetch
 * joins relative URLs to `apiBase` itself.
 */
export function createSealcommsAxiosAdapter(secureFetch: SecureFetch) {
  return async (config: AxiosLikeConfig): Promise<AxiosLikeResponse> => {
    const method = (config.method ?? 'get').toUpperCase()
    const res = await secureFetch(buildUrl(config), {
      method,
      headers: flatHeaders(config.headers),
      body: method === 'GET' || method === 'HEAD' ? undefined : (config.data as BodyInit | undefined),
      signal: config.signal,
      ...(config.withCredentials ? { credentials: 'include' as const } : {}),
    })
    let data: unknown
    if (config.responseType === 'blob') data = await res.blob()
    else if (config.responseType === 'arraybuffer') data = await res.arrayBuffer()
    else if (config.responseType === 'stream') data = res.body
    else {
      const text = await res.text()
      if (config.responseType === 'text') data = text
      else {
        try {
          data = text === '' ? '' : JSON.parse(text)
        }
        catch {
          data = text
        }
      }
    }
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => (headers[k] = v))
    const response: AxiosLikeResponse = { data, status: res.status, statusText: res.statusText, headers, config, request: null }
    const validate = config.validateStatus === undefined ? (s: number) => s >= 200 && s < 300 : config.validateStatus
    if (validate && !validate(res.status)) {
      const err = new Error(`Request failed with status code ${res.status}`) as Error & Record<string, unknown>
      err.name = 'AxiosError'
      err.isAxiosError = true
      err.code = res.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST'
      err.config = config
      err.response = response
      err.status = res.status
      throw err
    }
    return response
  }
}
