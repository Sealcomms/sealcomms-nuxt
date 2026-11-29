// The same playground started with environment overrides: runtime config mapping and the
// fail-closed BFF when its secret is not valid.
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { $fetch, fetch, setup } from '@nuxt/test-utils/e2e'
import { randomBytes, toBase64 } from '@santosalan/sealcomms/core'

describe('playground with environment overrides', async () => {
  await setup({
    rootDir: fileURLToPath(new URL('../playground', import.meta.url)),
    server: true,
    browser: false,
    env: {
      NUXT_SEALCOMMS_BFF_SECRET: 'too-short',
      NUXT_PUBLIC_SEALCOMMS_PINNED_SIGNING_KEYS: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=,BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo=',
      NUXT_PUBLIC_SEALCOMMS_LOGIN_PATH: '/signin',
    },
  })

  it('answers 503 misconfigured to sealed requests when the BFF secret is invalid', async () => {
    const res = await fetch('/api/v1/notes', { headers: { 'x-sealcomms-proof': toBase64(randomBytes(64)) } })
    expect(res.status).toBe(503)
    expect(res.headers.get('x-sealcomms-error')).toBe('misconfigured')
  })

  it('keeps proxying the unsealed mechanism endpoints', async () => {
    const res = await fetch('/api/sealcomms/details')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('maps NUXT_PUBLIC_SEALCOMMS_* into the public runtime config and keeps secrets out of it', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('/signin')
    expect(html).not.toContain('too-short')
    expect(html).not.toContain('WDUgpNKe6Vc7L1D8XquAdTm4Kmpbu5RykBYstldM7Os')
  })

  it('does not let the environment at start change the pinned keys (spec 2.4)', async () => {
    const html = await $fetch<string>('/')
    expect(html).not.toContain('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
    expect(html).not.toContain('pinnedSigningKeys')
    const scripts = [...new Set([...html.matchAll(/(?:src|href)="(\/_nuxt\/[^"]+\.js)"/g)].map(m => m[1]!))]
    expect(scripts.length).toBeGreaterThan(0)
    const bundle = (await Promise.all(scripts.map(src => $fetch<string>(src, { responseType: 'text' })))).join('\n')
    expect(bundle).toContain('BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo=')
    expect(bundle).not.toContain('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
  })
})
