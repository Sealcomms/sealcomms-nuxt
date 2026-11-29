import { describe, expect, it, vi } from 'vitest'
import type { SecureFetch } from '@santosalan/sealcomms'
import { createSealcommsAxiosAdapter } from '../src/runtime/axios'

describe('axios adapter', () => {
  it('maps an axios config to the sealed fetch and back', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json', 'x-a': '1' } }))
    const adapter = createSealcommsAxiosAdapter(fetch as unknown as SecureFetch)
    const res = await adapter({ url: '/v1/notes', method: 'post', params: { page: 2, tags: ['a', 'b'], skip: undefined }, headers: { toJSON: () => ({ 'Content-Type': 'application/json', 'Authorization': 'Bearer t' }) }, data: '{"x":1}' })
    expect(fetch).toHaveBeenCalledWith('/v1/notes?page=2&tags=a&tags=b', expect.objectContaining({ method: 'POST', body: '{"x":1}', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer t' } }))
    expect(res.status).toBe(201)
    expect(res.data).toEqual({ ok: true })
    expect(res.headers['x-a']).toBe('1')
  })

  it('rejects like axios on error statuses and lets sealed errors through', async () => {
    const adapter = createSealcommsAxiosAdapter(async () => new Response('{"message":"no"}', { status: 422 }))
    await expect(adapter({ url: '/v1/x' })).rejects.toMatchObject({ isAxiosError: true, response: { status: 422, data: { message: 'no' } } })
    const boom = new Error('sealed failure')
    const failing = createSealcommsAxiosAdapter(async () => {
      throw boom
    })
    await expect(failing({ url: '/v1/x' })).rejects.toBe(boom)
  })

  it('honours responseType and baseURL', async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('plain text', { status: 200 }))
    const adapter = createSealcommsAxiosAdapter(fetch as unknown as SecureFetch)
    const res = await adapter({ baseURL: '/v1/', url: 'notes', responseType: 'text' })
    expect(fetch.mock.calls[0]![0]).toBe('/v1/notes')
    expect(res.data).toBe('plain text')
  })
})
