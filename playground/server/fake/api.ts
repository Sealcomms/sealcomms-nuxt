// Playground only: a tiny in-memory Sealcomms API built on @santosalan/sealcomms/core. It is a demo,
// not a server implementation (no shared nonce store, no rate limits, keys in source).
import {
  BLOCK_SIZE,
  checkRoute,
  deriveBinding,
  detailsMessage,
  fileKey,
  formatTime,
  generateKeyPair,
  fromBase64,
  handshakeMessage,
  keyId,
  mechanismErrorBody,
  normalizePath,
  openRequestPayload,
  publicKeyFromSecret,
  randomBytes,
  sealBlocks,
  sealResponse,
  SERVER_ERROR_STATUS,
  signDetached,
  toBase64,
  toBase64Url,
  toHex,
  type DownloadDescriptor,
  type ServerErrorCode,
} from '@santosalan/sealcomms/core'

// Playground keys. The signing public key is pinned in nuxt.config.ts.
const SIGNING_SECRET = fromBase64('divZHXaGP/hF7fMZtZ4dF0haX59SVbIueY1minXXPjgFmS9PkDrwQdyjZtx5AywhFdAv2hpCKu+ZVS7nQjcFmg==')!
const TRANSPORT_SECRET = fromBase64('leEH3sxqJd+yQjlPwCwx2fcOY8FqSxf/9OPu2fT5gkM=')!
export const PLAYGROUND_PINNED_KEY = 'BZkvT5A68EHco2bceQMsIRXQL9oaQirvmVUu50I3BZo='

export interface FakeApiOptions {
  /** Path the API is mounted at, e.g. `/fake-api`. */
  mount: string
  bffSecrets: Record<string, string>
  requireRouteSignature: boolean
  handshakeRoutes: string[]
  excludedRoutes: string[]
}

type Json = unknown
interface Ctx { data: Json, sessionId: string | null, query: string }
type Result = { status?: number, json?: Json } | { file: { name: string, type: string, bytes: Uint8Array } }

const handshakes = new Map<string, { secret: Uint8Array, expires: number }>()
const sessions = new Map<string, { binding: Uint8Array, email: string }>()
const nonces = new Map<string, number>()
const notes: Array<{ id: number, text: string }> = [{ id: 1, text: 'Sealed hello from the fake API' }]

const now = () => Math.floor(Date.now() / 1000)

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } })
}

function error(code: ServerErrorCode): Response {
  return new Response(mechanismErrorBody(code, formatTime(now())), {
    status: SERVER_ERROR_STATUS[code],
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-sealcomms-error': code },
  })
}

function audienceOf(req: Request): string {
  // The BFF is the only peer here, so its forwarded host is trusted.
  const host = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host') || new URL(req.url).host
  return host.toLowerCase()
}

function details(audience: string): unknown {
  const tpub = publicKeyFromSecret(TRANSPORT_SECRET)
  const kid = keyId(tpub)
  const pub = toBase64(tpub)
  const signedAt = formatTime(now())
  const signingKeyId = keyId(SIGNING_SECRET.subarray(32))
  return {
    sealcomms: {
      version: 'sealcomms-v1',
      state: 'secure',
      server_time: formatTime(now()),
      key_id: kid,
      public_key: pub,
      signing_key_id: signingKeyId,
      signing_keys: [PLAYGROUND_PINNED_KEY],
      params: { block_size: BLOCK_SIZE, segment_size: BLOCK_SIZE * 4, parallel_segments: 2, window_minutes: 1, nonce_bytes: 24, replay_ttl: 180 },
      statement: {
        state: 'secure',
        key_id: kid,
        public_key: pub,
        signed_at: signedAt,
        audience,
        signing_key_id: signingKeyId,
        signature: signDetached(detailsMessage('secure', kid, pub, signedAt, audience), SIGNING_SECRET),
      },
    },
  }
}

function issueHandshake(audience: string): Response {
  const kp = generateKeyPair()
  const id = toBase64Url(randomBytes(32))
  const ttl = 120
  const expires = formatTime(now() + ttl)
  handshakes.set(id, { secret: kp.secretKey, expires: now() + ttl })
  const pub = toBase64(kp.publicKey)
  return json(200, {
    handshake: {
      id,
      public_key: pub,
      expires_at: expires,
      signing_key_id: keyId(SIGNING_SECRET.subarray(32)),
      signature: signDetached(handshakeMessage(id, pub, expires, audience), SIGNING_SECRET),
    },
  })
}

const routes: Record<string, (ctx: Ctx) => Result> = {
  'POST /v1/auth/login': (ctx) => {
    const d = (ctx.data ?? {}) as { email?: string, password?: string }
    if (!d.email || d.password !== 'secret') return { status: 422, json: { message: 'Invalid credentials' } }
    return { status: 200, json: { token: toBase64Url(randomBytes(24)), email: d.email } }
  },
  'GET /v1/me': ctx => ({ json: { email: sessions.get(ctx.sessionId ?? '')?.email ?? null } }),
  'GET /v1/notes': () => ({ json: { data: notes } }),
  'POST /v1/notes': (ctx) => {
    const text = String((ctx.data as { text?: unknown } | null)?.text ?? '').slice(0, 500)
    const note = { id: notes.length + 1, text }
    notes.push(note)
    return { status: 201, json: note }
  },
  'GET /v1/files/report': () => ({
    file: { name: 'report.txt', type: 'text/plain', bytes: new TextEncoder().encode('Sealed download from the playground.\n'.repeat(64)) },
  }),
  'POST /sealcomms/incidents': () => ({ json: null }),
}

function globMatch(path: string, globs: string[]): boolean {
  return globs.some(g => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(path))
}

export async function handleFakeApi(req: Request, opts: FakeApiOptions): Promise<Response> {
  const url = new URL(req.url)
  const full = normalizePath(url.pathname)
  const path = full.startsWith(opts.mount) ? full.slice(opts.mount.length) || '/' : full
  const method = req.method.toUpperCase()
  const audience = audienceOf(req)

  if (path === '/sealcomms/details') return json(200, details(audience))
  if (path === '/sealcomms/handshake' && method === 'POST') return issueHandshake(audience)
  if (path === '/sealcomms/client-incidents' && method === 'POST') return json(202, {})
  if (globMatch(path, opts.excludedRoutes)) return json(200, { plain: true, path, server_time: formatTime(now()) })

  const ct = (req.headers.get('content-type') ?? '').toLowerCase()
  const proof = req.headers.get('x-sealcomms-proof')
  let payload: unknown
  let handshake = null as { id?: unknown, public_key?: unknown } | null
  if (proof !== null) payload = proof
  else if (ct.includes('application/json')) {
    let body: unknown
    try {
      body = await req.json()
    }
    catch {
      return error('plain_body')
    }
    if (typeof body !== 'object' || body === null || typeof (body as { request?: unknown }).request !== 'string') return error('plain_body')
    payload = (body as { request: string }).request
    handshake = (body as { handshake?: typeof handshake }).handshake ?? null
  }
  else return error(req.body ? 'plain_body' : 'missing_proof')

  let binding: Uint8Array
  let scope: string
  let sessionId: string | null = null
  const isHandshake = opts.handshakeRoutes.includes(path)
  if (isHandshake) {
    const id = handshake?.id
    if (typeof id !== 'string' || id === '') return error('handshake_required')
    const entry = handshakes.get(id)
    handshakes.delete(id)
    if (!entry || entry.expires < now()) return error('handshake_expired')
    const cpk = fromBase64(handshake?.public_key)
    if (!cpk || cpk.length !== 32) return error('handshake_invalid')
    binding = deriveBinding(entry.secret, cpk, cpk, publicKeyFromSecret(entry.secret))
    scope = `h:${id}`
  }
  else {
    const auth = req.headers.get('authorization') ?? ''
    sessionId = auth.startsWith('Bearer ') ? auth.slice(7) : null
    const s = sessionId ? sessions.get(sessionId) : undefined
    if (!s) return error('missing_key')
    binding = s.binding
    scope = `s:${sessionId}`
  }

  const opened = openRequestPayload(binding, payload, now())
  if (!opened.ok) return error(opened.error)
  const env = opened.envelope
  const route = checkRoute({
    envelope: env,
    nonce: opened.nonce,
    method,
    path: url.pathname,
    query: url.search.replace(/^\?/, ''),
    headers: req.headers,
    bffSecrets: opts.bffSecrets,
    requireRouteSignature: opts.requireRouteSignature,
    now: now(),
  })
  if (!route.ok) return error(route.error)
  const nonceKey = `${scope}:${opened.minute}:${toHex(opened.nonce)}`
  if (nonces.has(nonceKey)) return error('replayed')
  nonces.set(nonceKey, now() + 180)
  for (const [k, exp] of nonces) if (exp < now()) nonces.delete(k)

  const handler = routes[`${method} ${path}`]
  const result: Result = handler ? handler({ data: env.data ?? null, sessionId, query: String(env.query) }) : { status: 404, json: { message: 'Not found' } }
  const rid = toBase64(opened.nonce)
  if ('file' in result) {
    const f = result.file
    const segmentSize = BLOCK_SIZE * 4
    const segments = Math.max(1, Math.ceil(f.bytes.length / segmentSize))
    const n = typeof env.segment === 'number' ? env.segment : 0
    if (n < 0 || n >= segments) return error('segment_out_of_range')
    const offset = n * segmentSize
    const prefix = randomBytes(16)
    const descriptor: DownloadDescriptor = {
      name: f.name,
      type: f.type,
      size: f.bytes.length,
      segment: n,
      segments,
      segment_size: segmentSize,
      first_block: offset / BLOCK_SIZE,
      block_size: BLOCK_SIZE,
      prefix: toBase64(prefix),
      etag: 'playground-report-1',
    }
    const sealed = sealResponse(binding, now(), { rid, method: String(env.method), path: String(env.path), status: 200, file: descriptor, data: null })
    const wire = sealBlocks(fileKey(sealed.minuteKey, prefix), prefix, f.bytes.subarray(offset, offset + segmentSize), { firstBlock: offset / BLOCK_SIZE, final: n === segments - 1 })
    return new Response(wire as BlobPart, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(wire.length), 'cache-control': 'no-store', 'x-sealcomms-envelope': sealed.payload },
    })
  }
  const status = result.status ?? 200
  if (isHandshake && status >= 200 && status < 300) {
    const r = result.json as { token?: string, email?: string }
    if (r?.token) sessions.set(r.token, { binding, email: r.email ?? '' })
  }
  // Sealed responses are HTTP 200 on the wire; the host status travels in the envelope (spec 1.2).
  const sealed = sealResponse(binding, now(), { rid, method: String(env.method), path: String(env.path), status, data: result.json ?? null })
  return json(200, { response: sealed.payload })
}
