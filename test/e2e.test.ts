// Builds the playground and drives it over HTTP: the real browser client (in Node) talks to the
// module's BFF, which forwards to the fake API that requires a valid route signature.
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { $fetch, fetch, setup, url } from '@nuxt/test-utils/e2e'
import { SealcommsClient, memoryStorage, isSealcommsError } from '@santosalan/sealcomms'
import { randomBytes, toBase64 } from '@santosalan/sealcomms/core'

const PINNED = 'BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo='

function client() {
  const base = new URL(url('/api'))
  return new SealcommsClient({
    apiBase: base.href,
    audience: base.host,
    pinnedSigningKeys: PINNED,
    handshakeRoutes: ['/v1/auth/login'],
    excludedRoutes: ['/public/*'],
    storage: memoryStorage(),
    bindingStorage: 'plain',
    wrapKeyStore: null,
    autoRefresh: false,
    logger: { warn: () => undefined },
  })
}

async function login(c: SealcommsClient): Promise<string> {
  const res = await c.fetch('/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'user@example.test', password: 'secret' }) })
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}

describe('playground', async () => {
  await setup({ rootDir: fileURLToPath(new URL('../playground', import.meta.url)), server: true, browser: false })

  it('proxies the details endpoint with no-store and the public host as audience', async () => {
    const res = await fetch('/api/sealcomms/details')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { sealcomms: { state: string, statement: { audience: string } } }
    expect(body.sealcomms.state).toBe('secure')
    expect(body.sealcomms.statement.audience).toBe(new URL(url('/')).host)
  })

  it('does not let a browser choose the audience through forwarded headers', async () => {
    const res = await fetch('/api/sealcomms/details', { headers: { 'x-forwarded-host': 'evil.example' } })
    const body = (await res.json()) as { sealcomms: { statement: { audience: string } } }
    expect(body.sealcomms.statement.audience).toBe(new URL(url('/')).host)
  })

  it('serves the download service worker with its scope header', async () => {
    const res = await fetch('/sealcomms-download-sw.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('javascript')
    expect(res.headers.get('service-worker-allowed')).toBe('/__sealcomms-download/')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect((await res.text()).length).toBeGreaterThan(1000)
    const fallback = await fetch('/__sealcomms-download/abc')
    expect(fallback.status).toBe(404)
    expect(fallback.headers.get('cache-control')).toBe('no-store')
  })

  it('logs in through a sealed handshake route and sends sealed requests', async () => {
    const c = client()
    await c.start()
    expect(c.state).toBe('SECURE')
    const token = await login(c)
    expect(c.hasSession).toBe(true)
    const auth = { authorization: `Bearer ${token}` }
    const notes = await c.fetch('/v1/notes', { headers: auth, query: { page: 1 } })
    expect(notes.status).toBe(200)
    expect(((await notes.json()) as { data: unknown[] }).data.length).toBeGreaterThan(0)
    const created = await c.fetch('/v1/notes', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'from the test' }) })
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({ text: 'from the test' })
    c.destroy()
  })

  it('downloads a file through sealed segments', async () => {
    const c = client()
    const token = await login(c)
    const result = await c.download('/v1/files/report', { headers: { authorization: `Bearer ${token}` } })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.name).toBe('report.txt')
      expect(await result.blob!.text()).toContain('Sealed download from the playground.')
    }
    c.destroy()
  })

  it('keeps the request sealed on the wire', async () => {
    const seen: string[] = []
    const base = new URL(url('/api'))
    const c = new SealcommsClient({
      apiBase: base.href,
      audience: base.host,
      pinnedSigningKeys: PINNED,
      handshakeRoutes: ['/v1/auth/login'],
      storage: memoryStorage(),
      bindingStorage: 'plain',
      wrapKeyStore: null,
      autoRefresh: false,
      fetch: async (input, init) => {
        if (init?.body) seen.push(String(init.body))
        return globalThis.fetch(input, init)
      },
    })
    await login(c)
    expect(seen.join('\n')).not.toContain('secret')
    expect(seen.join('\n')).toContain('"request"')
    c.destroy()
  })

  it('forwards raw sealed bodies through the BFF byte for byte', async () => {
    const c = client()
    const token = await login(c)
    const res = await c.fetch('/v1/echo', { method: 'POST', headers: { 'authorization': `Bearer ${token}`, 'content-type': 'text/csv' }, body: 'a,b\n1,2\n' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ type: 'text/csv', text: 'a,b\n1,2\n' })
    c.destroy()
  })

  it('shows the application only sealed response headers', async () => {
    const c = client()
    const token = await login(c)
    const res = await c.fetch('/v1/me', { headers: { authorization: `Bearer ${token}` } })
    expect(res.headers.get('x-account-tier')).toBe('demo')
    expect(res.headers.get('x-wire-only')).toBeNull()
    c.destroy()
  })

  it('refuses HEAD on protected routes locally', async () => {
    const c = client()
    const token = await login(c)
    const err = await c.fetch('/v1/notes', { method: 'HEAD', headers: { authorization: `Bearer ${token}` } }).catch(e => e)
    expect(isSealcommsError(err) && err.code).toBe('unsupported_method')
    c.destroy()
  })

  it('is refused by the API for a browser route outside the BFF allowlist', async () => {
    const c = client()
    const token = await login(c)
    const err = await c.fetch('/v1/admin', { headers: { authorization: `Bearer ${token}` } }).catch(e => e)
    expect(isSealcommsError(err) && err.code).toBe('route_not_allowed')
    c.destroy()
  })

  it('ignores route headers forged by the browser', async () => {
    const c = client()
    const token = await login(c)
    const res = await c.fetch('/v1/me', { headers: { 'authorization': `Bearer ${token}`, 'x-sealcomms-client': 'playground', 'x-sealcomms-route': 'GET /api/v1/notes', 'x-sealcomms-route-signature': 'forged' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ email: 'user@example.test' })
    c.destroy()
  })

  it('refuses a replayed sealed request at the API', async () => {
    const c = client()
    const token = await login(c)
    let replay: { input: string, init: RequestInit } | null = null
    const spy = new SealcommsClient({
      apiBase: new URL(url('/api')).href,
      audience: new URL(url('/')).host,
      pinnedSigningKeys: PINNED,
      handshakeRoutes: ['/v1/auth/login'],
      storage: memoryStorage(),
      bindingStorage: 'plain',
      wrapKeyStore: null,
      autoRefresh: false,
      logger: { warn: () => undefined },
      fetch: async (input, init) => {
        if (String(input).endsWith('/v1/notes')) replay = { input: String(input), init: { ...init } }
        return globalThis.fetch(input, init)
      },
    })
    const t2 = await login(spy)
    await spy.fetch('/v1/notes', { headers: { authorization: `Bearer ${t2}` } })
    expect(replay).not.toBeNull()
    const again = await globalThis.fetch(replay!.input, replay!.init)
    expect(again.status).toBe(409)
    expect(again.headers.get('x-sealcomms-error')).toBe('replayed')
    expect(token).not.toBe(t2)
    c.destroy()
    spy.destroy()
  })

  it('rejects an unsealed request to a protected route', async () => {
    const res = await fetch('/api/v1/notes', { headers: { 'x-sealcomms-proof': toBase64(randomBytes(64)), 'authorization': 'Bearer nope' } })
    expect(res.headers.get('x-sealcomms-error')).toBe('missing_key')
    const plain = await fetch('/api/v1/notes')
    expect(plain.headers.get('x-sealcomms-error')).toBe('missing_proof')
  })

  it('passes excluded routes through in plain', async () => {
    expect(await $fetch('/api/public/ping')).toMatchObject({ plain: true, path: '/public/ping' })
  })

  it('never sends protected requests during SSR', async () => {
    const html = await $fetch<string>('/ssr')
    expect(html).toContain('refused: unavailable')
    expect(html).toContain('plain /public/ping')
    expect(html).not.toContain('sent (unexpected)')
  })

  it('forwards the user address on plain SSR requests (F4)', async () => {
    const html = await $fetch<string>('/ssr')
    const m = /data-testid="forwarded">([^<]*)</.exec(html)
    expect(m?.[1]).toMatch(/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/)
  })

  it('never lets the SSR marker reach the API', async () => {
    const html = await $fetch<string>('/ssr')
    expect(html).toContain('data-testid="marker">no<')
  })

  it('strips the marker from requests to routes other than the BFF', async () => {
    const body = await $fetch<{ internal_marker: boolean }>('/fake-api/public/ping', { headers: { 'x-sealcomms-nuxt-internal': 'a'.repeat(64) } })
    expect(body.internal_marker).toBe(false)
  })

  it('ignores an internal SSR marker forged by a browser', async () => {
    const res = await fetch('/api/public/ping', { headers: { 'x-sealcomms-nuxt-internal': 'f'.repeat(64), 'x-forwarded-for': '6.6.6.6' } })
    const body = (await res.json()) as { forwarded_for: string | null }
    expect(body.forwarded_for).not.toContain('6.6.6.6')
  })

  it('renders pages with the transport state unknown on the server', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('data-testid="state">UNKNOWN')
  })

  it('exposes mechanism errors as SealcommsError', async () => {
    const c = client()
    await c.start()
    const err = await c.fetch('/v1/notes').catch(e => e)
    expect(isSealcommsError(err)).toBe(true)
    c.destroy()
  })
})
