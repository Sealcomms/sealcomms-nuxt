// Client plugin in a Nuxt runtime (happy-dom): state, sealed $fetch, hooks, i18n and session end.
import { describe, expect, it } from 'vitest'
import { useNuxtApp, useRoute } from '#imports'
import { createSealcommsAxiosAdapter, useSealcomms, useSealcommsFetch, sealcommsErrorOf } from '#imports'

const events = () => (globalThis as unknown as { __sealcommsTestEvents: { notices: string[], ended: string[], headersAsked: number } }).__sealcommsTestEvents

describe('client plugin', () => {
  it('provides the integration and starts in UNKNOWN', () => {
    const s = useSealcomms()
    expect(s.ssr).toBe(false)
    expect(['UNKNOWN', 'SECURE']).toContain(s.state.value)
    expect(useNuxtApp().$sealcommsFetch).toBe(s.$fetch)
  })

  it('starts the client after the host hooks and reaches SECURE', async () => {
    const s = useSealcomms()
    const c = await s.start()
    expect(c).not.toBeNull()
    expect(s.client.value).toBe(c)
    expect(s.state.value).toBe('SECURE')
    expect(s.hasSession.value).toBe(false)
  })

  it('logs in and sends sealed requests through $fetch', async () => {
    const s = useSealcomms()
    const login = await s.$fetch<{ token: string }>('/v1/auth/login', { method: 'POST', body: { email: 'user@example.test', password: 'secret' } })
    expect(typeof login.token).toBe('string')
    expect(s.hasSession.value).toBe(true)
    const notes = await s.$fetch<{ data: unknown[] }>('/v1/notes', { headers: { authorization: `Bearer ${login.token}` }, query: { page: 1 } })
    expect(notes.data.length).toBeGreaterThan(0)
    const raw = await s.fetch('/v1/notes', { method: 'POST', headers: { 'authorization': `Bearer ${login.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'n' }) })
    expect(raw.status).toBe(201)
  })

  it('uses the host i18n first, then module messages, then English', () => {
    const s = useSealcomms()
    expect(s.translate('sealcomms.unavailable')).toBe('Serviço indisponível')
    expect(s.translate('sealcomms.generic')).toBe('Custom generic text')
    expect(s.translate('sealcomms.close')).toBe('Close')
  })

  it('ends the session on missing_key: hook, notice and redirect to the login page', async () => {
    const s = useSealcomms()
    const err = await s.$fetch('/v1/notes', { headers: { authorization: 'Bearer unknown-token' } }).catch(e => e)
    expect(sealcommsErrorOf(err)?.code).toBe('missing_key')
    expect(s.hasSession.value).toBe(false)
    expect(events().ended).toContain('session_ended')
    expect(events().notices).toContain('sealcomms.session_ended')
    await new Promise(r => setTimeout(r, 50))
    expect(useRoute().path).toBe('/login')
  })

  it('refuses protected requests without a session', async () => {
    const s = useSealcomms()
    const err = await s.$fetch('/v1/notes').catch(e => e)
    expect(sealcommsErrorOf(err)?.code).toBe('missing_key')
  })

  it('passes excluded routes through in plain', async () => {
    const s = useSealcomms()
    expect(await s.$fetch('/public/ping')).toMatchObject({ plain: true })
  })

  it('useSealcommsFetch runs on the client over the sealed $fetch', async () => {
    const { data, error } = await useSealcommsFetch<{ plain: boolean }>('/public/ping')
    await new Promise(r => setTimeout(r, 20))
    expect(error.value).toBeFalsy()
    expect(data.value).toMatchObject({ plain: true })
  })

  it('logout runs the session-end flow', async () => {
    const s = useSealcomms()
    await s.$fetch('/v1/auth/login', { method: 'POST', body: { email: 'user@example.test', password: 'secret' } })
    expect(s.hasSession.value).toBe(true)
    await s.logout()
    expect(s.hasSession.value).toBe(false)
    expect(events().ended).toContain('logout')
  })

  it('refuses forbidden form field names with a notified SealcommsError', async () => {
    const s = useSealcomms()
    const form = new FormData()
    form.append('__proto__[polluted]', 'x')
    const err = await s.$fetch('/v1/notes', { method: 'POST', headers: { authorization: 'Bearer t' }, body: form }).catch(e => e)
    const sealed = sealcommsErrorOf(err)
    expect(sealed?.code).toBe('forbidden_field')
    expect(sealed?.messageKey).toBe('sealcomms.generic')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  // Local refusals are notified (debounced 3 s), so they run after the session tests.
  it('sends form bodies as data and refuses untyped non-JSON strings (invalid_body)', async () => {
    const s = useSealcomms()
    const login = await s.$fetch<{ token: string }>('/v1/auth/login', { method: 'POST', body: { email: 'user@example.test', password: 'secret' } })
    const auth = { authorization: `Bearer ${login.token}` }
    const form = await s.$fetch<{ type: string | null, data: unknown }>('/v1/echo', { method: 'POST', headers: auth, body: new URLSearchParams({ 'a': '1', 'b': 'two words', 'tags[]': 'x' }) })
    expect(form).toMatchObject({ type: null, data: { a: '1', b: 'two words', tags: ['x'] } })
    const json = await s.$fetch<{ type: string | null, data: unknown }>('/v1/echo', { method: 'POST', headers: auth, body: { x: 1 } })
    expect(json).toMatchObject({ type: null, data: { x: 1 } })
    const csv = await s.$fetch<{ type: string, text: string }>('/v1/echo', { method: 'POST', headers: { ...auth, 'content-type': 'text/csv' }, body: 'a,b\n1,2' })
    expect(csv).toMatchObject({ type: 'text/csv', text: 'a,b\n1,2' })
    const err = await s.$fetch('/v1/echo', { method: 'POST', headers: auth, body: 'not json' }).catch(e => e)
    expect(sealcommsErrorOf(err)?.code).toBe('invalid_body')
    expect(sealcommsErrorOf(err)?.messageKey).toBe('sealcomms.generic')
  })

  it('carries axios-serialized bodies through the adapter', async () => {
    const s = useSealcomms()
    const login = await s.$fetch<{ token: string }>('/v1/auth/login', { method: 'POST', body: { email: 'user@example.test', password: 'secret' } })
    const adapter = createSealcommsAxiosAdapter(s.fetch)
    const headers = { authorization: `Bearer ${login.token}` }
    // What axios hands to an adapter after transformRequest: objects as JSON, URLSearchParams as a form string.
    const json = await adapter({ url: '/v1/echo', method: 'post', headers: { ...headers, 'Content-Type': 'application/json' }, data: '{"x":1}' })
    expect(json.data).toMatchObject({ data: { x: 1 } })
    const form = await adapter({ url: '/v1/echo', method: 'post', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' }, data: 'a=1&b=2' })
    expect(form.data).toMatchObject({ type: null, data: { a: '1', b: '2' } })
    const err = await adapter({ url: '/v1/echo', method: 'post', headers, data: 'plain words' }).catch(e => e)
    expect(sealcommsErrorOf(err)?.code).toBe('invalid_body')
  })
})
