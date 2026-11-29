import { describe, expect, it } from 'vitest'
import { SealcommsError } from '@santosalan/sealcomms'
import { absoluteLookingPatterns, endpointPaths, invalidPathPatterns, isProtected, joinPath, matchesRoute, pathPatterns, resolveApiBase, resolveTarget, sealcommsErrorOf, ssrRefusal, toBool, toList } from '../src/runtime/shared'

describe('environment values', () => {
  it('reads lists from arrays, JSON strings and comma-separated strings', () => {
    expect(toList(['/a', ' /b ', ''])).toEqual(['/a', '/b'])
    expect(toList('/v1/auth/login, /v1/auth/password/reset')).toEqual(['/v1/auth/login', '/v1/auth/password/reset'])
    expect(toList('["/x","/y"]')).toEqual(['/x', '/y'])
    expect(toList('[broken')).toEqual([])
    expect(toList(undefined)).toEqual([])
    expect(toList('')).toEqual([])
  })

  it('reads booleans', () => {
    expect(toBool('true')).toBe(true)
    expect(toBool('0')).toBe(false)
    expect(toBool('nonsense', true)).toBe(true)
    expect(toBool(undefined)).toBe(false)
  })
})

describe('paths', () => {
  it('joins paths', () => {
    expect(joinPath('/', '/api')).toBe('/api')
    expect(joinPath('/app/', 'api/')).toBe('/app/api')
    expect(joinPath('')).toBe('/')
  })

  it('defaults the API base to the BFF prefix under the app base URL', () => {
    expect(resolveApiBase({ apiBase: '', bffPrefix: '/api' })).toBe('/api')
    expect(resolveApiBase({ apiBase: '', bffPrefix: '/bff' }, '/app/')).toBe('/app/bff')
    expect(resolveApiBase({ apiBase: 'https://api.example.com/v1', bffPrefix: '/api' }, '/app/')).toBe('https://api.example.com/v1')
    expect(resolveApiBase({ apiBase: '/custom', bffPrefix: '/api' }, '/app/')).toBe('/custom')
  })

  it('fills endpoint defaults', () => {
    expect(endpointPaths({ details: '/x/details', handshake: '' })).toEqual({
      details: '/x/details',
      handshake: '/sealcomms/handshake',
      clientIncidents: '/sealcomms/client-incidents',
      incidents: '/sealcomms/incidents',
    })
  })
})

describe('route classification (SSR guard)', () => {
  const base = new URL('https://app.example.test/api')
  const c = { base, endpoints: endpointPaths({}), excludedRoutes: ['/public/*', '/webhooks/*'], publishedExclusions: ['/public/*', '/webhooks/*'] }

  it('resolves relative targets against the API base like the client', () => {
    expect(resolveTarget('/v1/notes', base).href).toBe('https://app.example.test/api/v1/notes')
    expect(resolveTarget('v1/notes?x=1', base).href).toBe('https://app.example.test/api/v1/notes?x=1')
    expect(resolveTarget('https://other.test/x', base).href).toBe('https://other.test/x')
  })

  it('treats API routes as protected', () => {
    expect(isProtected(resolveTarget('/v1/notes', base), c)).toBe(true)
    expect(isProtected(resolveTarget('/sealcomms/incidents', base), c)).toBe(false)
  })

  it('leaves mechanism endpoints, excluded routes and other origins alone', () => {
    expect(isProtected(resolveTarget('/sealcomms/details', base), c)).toBe(false)
    expect(isProtected(resolveTarget('/public/ping', base), c)).toBe(false)
    expect(isProtected(resolveTarget('/webhooks/stripe', base), c)).toBe(false)
    expect(isProtected(new URL('https://cdn.example.test/x.json'), c)).toBe(false)
  })

  it('sends plain from the server only when both the local and the build-time published lists match (N7)', () => {
    const unpublished = { ...c, publishedExclusions: ['/webhooks/*'] }
    expect(isProtected(resolveTarget('/public/ping', base), unpublished)).toBe(true)
    expect(isProtected(resolveTarget('/public/ping', base), { ...c, publishedExclusions: [] })).toBe(true)
    expect(isProtected(resolveTarget('/public/ping', base), { ...c, publishedExclusions: undefined })).toBe(true)
    expect(isProtected(resolveTarget('/v1/notes', base), { ...c, publishedExclusions: ['/**'] })).toBe(true)
    // Browser-absolute patterns no longer match (4.7).
    expect(isProtected(resolveTarget('/public/ping', base), { ...c, excludedRoutes: ['/api/public/*'], publishedExclusions: ['/api/public/*'] })).toBe(true)
    // A path outside the API base is never plain.
    expect(isProtected(new URL('https://app.example.test/apix/public/ping'), { ...c, base: new URL('https://app.example.test/api') })).toBe(true)
  })

  it('matches path patterns as full paths and relative to the base', () => {
    expect(matchesRoute('/api/public/a', ['/public/*'], '/api')).toBe(true)
    expect(matchesRoute('/api/public/a/', ['/public/a'], '/api')).toBe(true)
    expect(matchesRoute('/api/public/a', ['/api/public/a'], '/api')).toBe(false)
    expect(matchesRoute('/apix/public/a', ['/public/*'], '/api')).toBe(false)
    expect(matchesRoute('/api/v1/notes', ['/public/*'], '/api')).toBe(false)
    expect(matchesRoute('/api/public/a/b', ['/public/*'], '/api')).toBe(false)
    expect(matchesRoute('/api/public/a/b', ['/public/**'], '/api')).toBe(true)
  })

  it('flags patterns written with the API base path', () => {
    expect(absoluteLookingPatterns(['/api/public/*', '/public/*', '/api', '/apis/x'], '/api/')).toEqual(['/api/public/*', '/api'])
    expect(absoluteLookingPatterns(['/public/*'], '/')).toEqual([])
  })

  it('rejects patterns that are not path patterns', () => {
    expect(invalidPathPatterns(['/ok/*', 'route.name', 'public/*', '/bad*'])).toEqual(['route.name', 'public/*', '/bad*'])
    expect(() => pathPatterns(['api.users'])).toThrow()
  })
})

describe('errors', () => {
  it('unwraps SealcommsError from ofetch errors', () => {
    const inner = new SealcommsError('missing_key')
    const wrapped = Object.assign(new Error('[GET] "/v1/notes": <no response>'), { cause: inner })
    expect(sealcommsErrorOf(wrapped)).toBe(inner)
    expect(sealcommsErrorOf(new Error('x'))).toBeNull()
    expect(sealcommsErrorOf(null)).toBeNull()
  })

  it('refuses SSR requests with an unavailable error', () => {
    const e = ssrRefusal('/api/v1/notes')
    expect(e.code).toBe('unavailable')
    expect(e.messageKey).toBe('sealcomms.unavailable')
  })
})
