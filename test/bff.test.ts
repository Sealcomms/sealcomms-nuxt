import { describe, expect, it, vi } from 'vitest'
import { checkRoute, randomBytes, toBase64 } from '@santosalan/sealcomms/core'
import { browserBaseOf, handleBffRequest, resetWarnings, signRequest, upstreamUrl, type BffSettings } from '../src/runtime/server/bff'

const SECRET = 'a-bff-secret-that-is-long-enough-1234567890'
const settings: BffSettings = {
  clientId: 'web',
  secret: SECRET,
  upstream: 'http://api.internal/api',
  trustForwardedHeaders: false,
  excludedRoutes: ['/public/*'],
}

const proof = () => toBase64(randomBytes(64))

interface Captured { url: string, init: RequestInit, headers: Headers, body: string | null }

function upstream(answer: () => Response = () => new Response('{"response":"x"}', { status: 200, headers: { 'content-type': 'application/json', 'x-sealcomms-envelope': 'E' } })) {
  const calls: Captured[] = []
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    let body: string | null = null
    if (init?.body) body = await new Response(init.body as BodyInit).text()
    calls.push({ url: String(url), init: init ?? {}, headers, body })
    return answer()
  }) as unknown as typeof globalThis.fetch
  return { calls, fetch }
}

function browser(path: string, init: RequestInit = {}, host = 'app.example.test') {
  return new Request(`http://${host}${path}`, init)
}

function ctx(request: Request, apiPath: string, f: typeof fetch, extra: object = {}) {
  return { request, apiPath, browserPath: new URL(request.url).pathname, peer: { host: 'app.example.test', proto: 'https', ip: '203.0.113.9' }, fetch: f, logger: { warn: vi.fn(), error: vi.fn() }, ...extra }
}

describe('BFF proxy', () => {
  it('signs sealed requests and strips route headers sent by the browser', async () => {
    const up = upstream()
    const p = proof()
    const req = browser('/api/v1/notes?page=2', {
      headers: { 'x-sealcomms-proof': p, 'x-sealcomms-route': 'GET /forged', 'x-sealcomms-client': 'evil', 'x-sealcomms-route-signature': 'zzz', 'authorization': 'Bearer t' },
    })
    const res = await handleBffRequest(settings, ctx(req, '/v1/notes', up.fetch))
    expect(res.status).toBe(200)
    expect(res.headers.get('x-sealcomms-envelope')).toBe('E')
    const call = up.calls[0]!
    expect(call.url).toBe('http://api.internal/api/v1/notes?page=2')
    expect(call.headers.get('x-sealcomms-client')).toBe('web')
    expect(call.headers.get('x-sealcomms-route')).toBe('GET /api/v1/notes')
    expect(call.headers.get('x-sealcomms-proof')).toBe(p)
    expect(call.headers.get('authorization')).toBe('Bearer t')
    const nonce = Uint8Array.from(atob(p), ch => ch.charCodeAt(0)).subarray(0, 24)
    const check = checkRoute({
      envelope: { method: 'GET', path: '/api/v1/notes', query: 'page=2' },
      nonce,
      method: 'GET',
      path: '/api/v1/notes',
      query: 'page=2',
      headers: call.headers,
      bffSecrets: { web: SECRET },
      now: Date.now() / 1000,
    })
    expect(check).toEqual({ ok: true, bffClient: 'web' })
  })

  it('signs the JSON carrier and forwards the body byte for byte', async () => {
    const up = upstream()
    const body = JSON.stringify({ request: proof() })
    const req = browser('/api/v1/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    await handleBffRequest(settings, ctx(req, '/v1/notes', up.fetch))
    expect(up.calls[0]!.body).toBe(body)
    expect(up.calls[0]!.headers.get('x-sealcomms-route')).toBe('POST /api/v1/notes')
  })

  it('ignores browser forwarding headers unless trusted', async () => {
    const up = upstream()
    const req = browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof(), 'x-forwarded-host': 'evil.test', 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '6.6.6.6' } })
    await handleBffRequest(settings, ctx(req, '/v1/notes', up.fetch))
    const h = up.calls[0]!.headers
    expect(h.get('x-forwarded-host')).toBe('app.example.test')
    expect(h.get('x-forwarded-proto')).toBe('https')
    expect(h.get('x-forwarded-for')).toBe('203.0.113.9')
    expect(h.get('x-real-ip')).toBeNull()
  })

  const proxied = { 'x-forwarded-host': 'public.example.test:8443, inner', 'x-forwarded-proto': 'https,http', 'x-forwarded-for': '198.51.100.7' }

  it('reads forwarded headers from a trusted proxy, first entry only, and appends the peer', async () => {
    const up = upstream()
    const req = browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof(), ...proxied } })
    await handleBffRequest({ ...settings, trustForwardedHeaders: true, trustedProxies: '203.0.113.0/24' }, ctx(req, '/v1/notes', up.fetch))
    const h = up.calls[0]!.headers
    expect(h.get('x-forwarded-host')).toBe('public.example.test:8443')
    expect(h.get('x-forwarded-proto')).toBe('https')
    expect(h.get('x-forwarded-for')).toBe('198.51.100.7, 203.0.113.9')
  })

  it('ignores forwarded headers from a peer that is not a listed proxy', async () => {
    const up = upstream()
    const req = browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof(), ...proxied } })
    await handleBffRequest({ ...settings, trustForwardedHeaders: true, trustedProxies: ['10.0.0.0/8'] }, ctx(req, '/v1/notes', up.fetch))
    const h = up.calls[0]!.headers
    expect(h.get('x-forwarded-host')).toBe('app.example.test')
    expect(h.get('x-forwarded-for')).toBe('203.0.113.9')
  })

  it('applies the same rule to the details proxy (the audience the API signs)', async () => {
    const up = upstream(() => new Response('{}', { status: 200 }))
    await handleBffRequest(settings, ctx(browser('/api/sealcomms/details', { headers: proxied }), '/sealcomms/details', up.fetch))
    expect(up.calls[0]!.headers.get('x-forwarded-host')).toBe('app.example.test')
    expect(up.calls[0]!.headers.get('x-forwarded-for')).toBe('203.0.113.9')
  })

  it('proxies details and handshake with no-store and the public host, without route headers', async () => {
    const up = upstream(() => new Response('{"sealcomms":{}}', { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' } }))
    const details = await handleBffRequest(settings, ctx(browser('/api/sealcomms/details', { headers: { 'x-sealcomms-route': 'GET /x' } }), '/sealcomms/details', up.fetch))
    expect(details.headers.get('cache-control')).toBe('no-store')
    const hs = await handleBffRequest(settings, ctx(browser('/api/sealcomms/handshake', { method: 'POST' }), '/sealcomms/handshake', up.fetch))
    expect(hs.headers.get('cache-control')).toBe('no-store')
    expect(up.calls[0]!.url).toBe('http://api.internal/api/sealcomms/details')
    expect(up.calls[0]!.headers.get('x-forwarded-host')).toBe('app.example.test')
    expect(up.calls[0]!.headers.get('x-sealcomms-route')).toBeNull()
    expect(up.calls[1]!.init.method).toBe('POST')
  })

  it('answers 503 misconfigured to sealed requests without a valid secret', async () => {
    const up = upstream()
    const res = await handleBffRequest({ ...settings, secret: 'short' }, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof() } }), '/v1/notes', up.fetch))
    expect(res.status).toBe(503)
    expect(res.headers.get('x-sealcomms-error')).toBe('misconfigured')
    expect(((await res.json()) as { sealcomms_error: { code: string } }).sealcomms_error.code).toBe('misconfigured')
    expect(up.calls).toHaveLength(0)
  })

  it('logs a throttled warning for 503 misconfigured, without the secret', async () => {
    const up = upstream()
    const logger = { warn: vi.fn(), error: vi.fn() }
    resetWarnings()
    const bad = { ...settings, clientId: 'logged', secret: 'short-secret-value' }
    for (let i = 0; i < 3; i++) {
      await handleBffRequest(bad, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof() } }), '/v1/notes', up.fetch, { logger }))
    }
    expect(logger.warn).toHaveBeenCalledTimes(1)
    const text = String(logger.warn.mock.calls[0]![0])
    expect(text).toContain('misconfigured')
    expect(text).toContain('NUXT_SEALCOMMS_BFF_SECRET')
    expect(text).not.toContain('short-secret-value')
  })

  it('hints at the secret when the API refuses the route signature', async () => {
    const up = upstream(() => new Response('{"sealcomms_error":{"code":"route_signature","server_time":"2026-11-29T12:00:00Z"}}', { status: 403, headers: { 'x-sealcomms-error': 'route_signature' } }))
    const logger = { warn: vi.fn(), error: vi.fn() }
    const res = await handleBffRequest(settings, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof() } }), '/v1/notes', up.fetch, { logger }))
    expect(res.status).toBe(403)
    expect(String(logger.warn.mock.calls[0]![0])).toContain('SEALCOMMS_BFF_SECRET_<ID>')
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(SECRET)
  })

  it('still forwards plain requests (no sealed carrier) without a secret and without route headers', async () => {
    const up = upstream(() => new Response('{}', { status: 200 }))
    const res = await handleBffRequest({ ...settings, secret: '' }, ctx(browser('/api/public/ping'), '/public/ping', up.fetch))
    expect(res.status).toBe(200)
    expect(up.calls[0]!.headers.get('x-sealcomms-route')).toBeNull()
  })

  it('does not look for a nonce on excluded routes (multipart without nonce header)', async () => {
    const up = upstream(() => new Response('{}', { status: 200 }))
    const form = new FormData()
    form.append('file', new Blob(['hello']), 'a.txt')
    const res = await handleBffRequest(settings, ctx(browser('/api/public/upload', { method: 'POST', body: form }), '/public/upload', up.fetch))
    expect(res.status).toBe(200)
    expect(up.calls).toHaveLength(1)
  })

  it('refuses an undecodable sealed carrier with 400 invalid_payload', async () => {
    const up = upstream()
    const res = await handleBffRequest(settings, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': '%%%' } }), '/v1/notes', up.fetch))
    expect(res.status).toBe(400)
    expect(res.headers.get('x-sealcomms-error')).toBe('invalid_payload')
  })

  it('answers 503 misconfigured without an upstream', async () => {
    const up = upstream()
    const res = await handleBffRequest({ ...settings, upstream: '' }, ctx(browser('/api/v1/notes'), '/v1/notes', up.fetch))
    expect(res.status).toBe(503)
  })

  it('answers 502 when the upstream cannot be reached, without logging request data', async () => {
    const failing = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const logger = { warn: vi.fn(), error: vi.fn() }
    const p = proof()
    const res = await handleBffRequest(settings, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': p } }), '/v1/notes', failing, { logger }))
    expect(res.status).toBe(502)
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(p)
  })

  it('uses the same-app fetch for relative upstreams', async () => {
    const localFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    const res = await handleBffRequest({ ...settings, upstream: '/fake-api' }, ctx(browser('/api/public/ping?x=1'), '/public/ping', undefined as never, { localFetch }))
    expect(res.status).toBe(200)
    expect(localFetch).toHaveBeenCalledWith('/fake-api/public/ping?x=1', expect.anything())
  })

  it('passes sealed answers and mechanism errors through unchanged', async () => {
    const up = upstream(() => new Response('{"sealcomms_error":{"code":"window_expired","server_time":"2026-11-29T12:00:00Z"}}', { status: 400, headers: { 'x-sealcomms-error': 'window_expired', 'content-type': 'application/json' } }))
    const res = await handleBffRequest(settings, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof() } }), '/v1/notes', up.fetch))
    expect(res.status).toBe(400)
    expect(res.headers.get('x-sealcomms-error')).toBe('window_expired')
  })

  it('lets the host add API authentication', async () => {
    const up = upstream()
    await handleBffRequest(settings, ctx(browser('/api/v1/me', { headers: { 'x-sealcomms-proof': proof() } }), '/v1/me', up.fetch, {
      transformHeaders: (h: Headers) => h.set('authorization', 'Bearer from-cookie'),
    }))
    expect(up.calls[0]!.headers.get('authorization')).toBe('Bearer from-cookie')
  })
})

describe('SSR marker never goes upstream', () => {
  const marker = { 'x-sealcomms-nuxt-internal': 'a'.repeat(64) }

  it('is removed from forwarded requests and from the details proxy', async () => {
    const up = upstream(() => new Response('{}', { status: 200 }))
    await handleBffRequest(settings, ctx(browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof(), ...marker } }), '/v1/notes', up.fetch))
    await handleBffRequest(settings, ctx(browser('/api/public/ping', { headers: marker }), '/public/ping', up.fetch))
    await handleBffRequest(settings, ctx(browser('/api/sealcomms/details', { headers: marker }), '/sealcomms/details', up.fetch))
    expect(up.calls).toHaveLength(3)
    for (const c of up.calls) expect(c.headers.has('x-sealcomms-nuxt-internal')).toBe(false)
  })

  it('is removed by signRequest', () => {
    const out = signRequest(settings, { request: browser('/api/v1/notes', { headers: { 'x-sealcomms-proof': proof(), ...marker } }), browserPath: '/api/v1/notes', apiUrl: 'http://api.internal/api/v1/notes', peer: {} })
    expect(out.ok && out.headers.has('x-sealcomms-nuxt-internal')).toBe(false)
  })
})

describe('helpers for hosts with their own proxy', () => {
  it('signs one request with a different API method and path', () => {
    const p = proof()
    const out = signRequest(settings, {
      request: browser('/bff/notes/7', { method: 'DELETE', headers: { 'x-sealcomms-proof': p } }),
      browserPath: '/bff/notes/7',
      apiUrl: 'http://api.internal/api/v2/notes/7/delete',
      apiMethod: 'POST',
      peer: { host: 'app.example.test', proto: 'https' },
    })
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.signed).toBe(true)
      expect(out.headers.get('x-sealcomms-route')).toBe('DELETE /bff/notes/7')
      expect(out.headers.get('x-forwarded-host')).toBe('app.example.test')
    }
  })

  it('builds upstream URLs and the browser base path', () => {
    expect(upstreamUrl('http://api/api/', '/v1/x')?.href).toBe('http://api/api/v1/x')
    expect(upstreamUrl('', '/v1/x')).toBeNull()
    expect(browserBaseOf('/app/api/v1/x', '/v1/x')).toBe('/app/api')
    expect(browserBaseOf('/api', '/')).toBe('/api')
  })
})
