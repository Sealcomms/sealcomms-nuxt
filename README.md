# @santosalan/sealcomms-nuxt

Nuxt module for **Sealcomms** (`sealcomms-v1`). Sealcomms adds end-to-end encryption between the browser and your API, on top of TLS. This module wires the [`@santosalan/sealcomms`](https://github.com/Sealcomms/sealcomms-js) JavaScript package into Nuxt:

- **A browser client.** It is created only in the browser and exposed through `useSealcomms()`, `$sealcommsFetch` (an ofetch instance) and `useSealcommsFetch()`.
- **A BFF proxy route in Nitro**, default prefix `/api`. It forwards sealed requests to your API byte for byte and signs each route with the BFF secret.
- **The download service worker**, served by the module.
- **SSR safety.** Nothing cryptographic runs during server rendering, and protected requests are never sent in plain from the server.

It works with Nuxt 3 (≥ 3.12) and Nuxt 4.

## Install in 5 minutes

**1. Add the module.** While the repositories are private, install from GitHub. You need SSH access to both repositories, because the module depends on `github:Sealcomms/sealcomms-js`. npm clones both and builds them on install (`prepare` script); `dist/` is not committed.

```bash
npm install github:Sealcomms/sealcomms-nuxt#<full commit sha of v1.0.0-beta.4>
```

Install by **full commit SHA** until the packages are on the registry with npm provenance: never a branch, and not a tag either, because tags can be moved. The module itself depends on `github:Sealcomms/sealcomms-js#5189873c481127e888e85aff2a658cee271afdff` (the commit of the core's `v1.0.0-beta.4`). A moving reference would change the code, and the pin checks, under you.

**Updating:** take the release tag, resolve it to its commit with `git rev-parse <tag>^{commit}` in a clone, review the diff, and put the new SHA in your `package.json`. This module's own dependency on the core is updated the same way. Once both packages are published with provenance, switch to exact registry versions and check them with `npm audit signatures`.

### Install from local checkouts

Installing apps straight from sibling checkouts (`npm install file:../../sealcomms-*`) does not work. Both packages run `prepare` in parallel inside their checkouts, and the Nuxt build then imports the core's `dist/` while the core build is rewriting it (`NUXT_B8018`). Build output is also written into the package repositories.

Pack both packages instead, into a folder of the app:

```bash
# from the app directory; adjust the checkout paths
APP="$PWD"; mkdir -p vendor
# build each checkout once (or rely on an earlier npm install there), then pack without scripts
(cd ../sealcomms-js && npm run build && npm pack --ignore-scripts --pack-destination "$APP/vendor")
(cd ../sealcomms-nuxt && npm run build && npm pack --ignore-scripts --pack-destination "$APP/vendor")
```

Then depend on the tarballs, with an override so the module uses the same core tarball instead of fetching its git dependency:

```json
{
  "dependencies": {
    "@santosalan/sealcomms": "file:vendor/santosalan-sealcomms-1.0.0-beta.4.tgz",
    "@santosalan/sealcomms-nuxt": "file:vendor/santosalan-sealcomms-nuxt-1.0.0-beta.4.tgz"
  },
  "overrides": {
    "@santosalan/sealcomms": "$@santosalan/sealcomms"
  }
}
```

Tarballs never run `prepare`. Re-pack and reinstall after changing a checkout. `npm run dev:link-core` (see Development) is only for working on this module, not for apps.

Then add the module to `nuxt.config.ts`. You can also use `npx nuxi module add @santosalan/sealcomms-nuxt` once the package is published.

```ts
export default defineNuxtConfig({
  modules: ['@santosalan/sealcomms-nuxt'],
  sealcomms: {
    handshakeRoutes: ['/v1/auth/login', '/v1/auth/password/reset'],
    loginRoutes: ['/v1/auth/login'],
    excludedRoutes: ['/v1/webhooks/*'],
    // Public signing keys of your API (current, next), inlined into the client bundle at build time.
    pinnedSigningKeys: 'base64CurrentKey=,base64NextKey=',
  },
})
```

Route lists take path patterns that start with `/`: `*` matches one segment and `**` any number of segments. Invalid patterns fail the build.

**Every list is relative to the URL path of the API base** (spec 4.7). This covers `excludedRoutes`, `handshakeRoutes`, `loginRoutes` and `publishedExclusions`. With the default base `/api`, write `/public/*`, never `/api/public/*`. A path outside the base never matches, so it is never sent in plain. The build warns about patterns that start with the base path.

Also set `publishedExclusions` to a build-time copy of what the API publishes as excluded (`published_exclusions`, written relative to the API mount: e.g. `/public/*` for `/api/public/*`). Without it, nothing on the API is sent in plain from SSR. Browser and SSR decide with the same `sealcomms-js` rule, so the two can't disagree. The pins can also come from `SEALCOMMS_PINNED_SIGNING_KEYS` in the **build** environment. They cannot be changed when the server starts (see Security).

**2. Set the server environment.** Example `.env`:

```dotenv
# The API the BFF forwards to. /api/v1/notes in the browser becomes <upstream>/v1/notes.
NUXT_SEALCOMMS_UPSTREAM=http://api.internal/api
# Must match SEALCOMMS_BFF_CLIENTS and SEALCOMMS_BFF_SECRET_<ID> on the API.
NUXT_SEALCOMMS_BFF_CLIENT_ID=web
NUXT_SEALCOMMS_BFF_SECRET=at-least-32-bytes-of-random-text
```

**3. Call your API with the sealed `$fetch`:**

```ts
const { $sealcommsFetch } = useNuxtApp()
const { token } = await $sealcommsFetch('/v1/auth/login', { method: 'POST', body: { email, password } })
const notes = await $sealcommsFetch('/v1/notes', { headers: { authorization: `Bearer ${token}` } })
```

`nuxi dev` and `nuxi preview` read `.env`. The production server (`node .output/server/index.mjs`) does **not** read it: set the variables in the process environment (systemd `EnvironmentFile=`, Docker `env_file`, your platform's settings), or run `node --env-file=.env .output/server/index.mjs` (Node ≥ 20.6).

That is all. Relative URLs are joined to the API base, which defaults to the BFF prefix `/api`. Bodies, queries and answers keep their usual `$fetch` shape, and encryption happens underneath.

## Environment variables

Every option is in `runtimeConfig`, so it can be overridden at run time with the standard Nuxt variables. Lists accept a comma-separated string or a JSON array.

| Variable | Default | Meaning |
| --- | --- | --- |
| `NUXT_PUBLIC_SEALCOMMS_API_BASE` | BFF prefix (`/api`) | Base URL the browser calls. Set an absolute URL to call an API directly, without the BFF. |
| `SEALCOMMS_PUBLISHED_EXCLUSIONS` | — | **Build time only.** Copy of the API's published exclusions, relative to the API base (e.g. `/public/*`), comma-separated; the `publishedExclusions` option wins. |
| `SEALCOMMS_PINNED_SIGNING_KEYS` | — | **Build time only** (read by `nuxi build`, inlined into the bundle). Comma-separated base64 Ed25519 public keys; the `pinnedSigningKeys` option wins. Without pins the client stays `UNAVAILABLE`, except in dev mode. |
| `NUXT_PUBLIC_SEALCOMMS_RUNTIME_PINNED_SIGNING_KEYS` | — | Pins read at start. Only exists when `allowRuntimePins: true` was set at build time, and gives up the guarantee of spec 2.4 (see Security). |
| `NUXT_PUBLIC_SEALCOMMS_DEV` | `true` under `nuxi dev`, else `false` | Accept unsigned answers when nothing is pinned. Always off in production builds, whatever the value. |
| `NUXT_PUBLIC_SEALCOMMS_BINDING_STORAGE` | `auto` | `auto`, `wrapped` or `plain` (see Security). |
| `NUXT_PUBLIC_SEALCOMMS_STORAGE` | `local` | `local` or `session`: where the session record lives. Use the same scope as your auth token. |
| `NUXT_PUBLIC_SEALCOMMS_STORAGE_KEY` | `sealcomms.session` | Storage key of the record. |
| `NUXT_PUBLIC_SEALCOMMS_CREDENTIALS` | fetch default | Credentials mode for the mechanism's own calls (`include` for cookie sessions on another origin). |
| `NUXT_PUBLIC_SEALCOMMS_HANDSHAKE_ROUTES` | — | Routes that consume a handshake (login, password reset, …). Path patterns (`/…`, `*`, `**`). |
| `NUXT_PUBLIC_SEALCOMMS_LOGIN_ROUTES` | = handshake routes | Handshake routes whose 2xx answer starts a session. |
| `NUXT_PUBLIC_SEALCOMMS_EXCLUDED_ROUTES` | — | Routes outside the mechanism. They must match the API configuration. |
| `NUXT_PUBLIC_SEALCOMMS_ENDPOINTS_DETAILS` (`_HANDSHAKE`, `_CLIENT_INCIDENTS`, `_INCIDENTS`) | `/sealcomms/...` | Endpoint paths relative to the API base. |
| `NUXT_PUBLIC_SEALCOMMS_LOGIN_PATH` | `/login` | Page to go to when the session ends; empty disables the redirect. |
| `NUXT_PUBLIC_SEALCOMMS_SSR` | `throw` | Protected requests during SSR: `throw` or `skip`. |
| `NUXT_PUBLIC_SEALCOMMS_NOTIFY_CONSOLE` | `true` | Also log notices with `console.warn`. |
| `NUXT_PUBLIC_SEALCOMMS_SERVICE_WORKER_ENABLED` | `true` | Register the download worker after login. |
| `NUXT_SEALCOMMS_UPSTREAM` | — | **Server only.** API base URL the BFF forwards to. A path such as `/fake-api` targets a route of the same Nitro app. |
| `NUXT_SEALCOMMS_BFF_CLIENT_ID` | — | **Server only.** BFF client id (`^[a-z0-9][a-z0-9_-]{0,31}$`). Falls back to `SEALCOMMS_BFF_CLIENT_ID`. |
| `NUXT_SEALCOMMS_BFF_SECRET` | — | **Server only.** At least 32 bytes. Falls back to `SEALCOMMS_BFF_SECRET`. |
| `NUXT_SEALCOMMS_TRUST_FORWARDED_HEADERS` | `false` | **Server only.** Read `x-forwarded-host/proto/for`, but only from peers listed in `trustedProxies`. |
| `NUXT_SEALCOMMS_TRUSTED_PROXIES` | — | **Server only.** IPs/CIDRs of your own front proxies (comma-separated), e.g. `10.0.0.0/8,127.0.0.1`. |

The following are build-time options in `nuxt.config.ts` only, because they decide which routes exist:
- `bff.enabled`
- `bff.prefix`
- `serviceWorker.path`
- `messages`
- `i18n`
- `autoStart`

## Options

```ts
sealcomms: {
  apiBase: '',                 // default: the BFF prefix under app.baseURL
  pinnedSigningKeys: '',        // build time; default SEALCOMMS_PINNED_SIGNING_KEYS
  allowRuntimePins: false,      // opt-in: NUXT_PUBLIC_SEALCOMMS_RUNTIME_PINNED_SIGNING_KEYS at start
  publishedExclusions: [],      // build time; default SEALCOMMS_PUBLISHED_EXCLUSIONS
  dev: undefined,              // default: nuxt.options.dev
  bindingStorage: 'auto',
  storage: 'local',
  storageKey: 'sealcomms.session',
  credentials: '',
  endpoints: {},               // { details, handshake, clientIncidents, incidents }
  handshakeRoutes: [],
  loginRoutes: [],
  excludedRoutes: [],
  loginPath: '/login',
  autoStart: true,             // start when the app is mounted
  ssr: 'throw',
  notifyConsole: true,
  i18n: true,                  // use $i18n when @nuxtjs/i18n is installed
  messages: {},                // per-key overrides of the English texts
  serviceWorker: { enabled: true, path: '/sealcomms-download-sw.js' },
  bff: { enabled: true, prefix: '/api', clientId: '', secret: '', upstream: '', trustForwardedHeaders: false, trustedProxies: [] },
}
```

Route lists are relative to the API base path: `/v1/auth/login`, not `/api/v1/auth/login` (spec 4.7).

## How the BFF works

```
browser ──TLS──▶ Nuxt/Nitro  /api/**  ──▶  API  <upstream>/**
  seals requests         forwards bodies byte for byte        opens, checks route signature,
  opens responses        signs "GET /api/v1/notes" → API path  seals the response (HTTP 200)
```

For every request under the prefix, the built-in route does the following:

1. **Strips route headers.** It removes the `x-sealcomms-client`, `x-sealcomms-route` and `x-sealcomms-route-signature` headers a browser may send, along with hop-by-hop headers.
2. **Signs the route.** It reads the nonce of the sealed payload without opening anything (proof header, JSON `request` or multipart `x-sealcomms-nonce`). Then it signs `METHOD browser-path` with your client id and secret, against the API method and path it actually calls.
3. **Forwards the public host.** It sets `x-forwarded-host`, `x-forwarded-proto` and `x-forwarded-for`, so the API signs the right audience and rate-limits the right IP.
   - Incoming forwarding headers are read only when `trustForwardedHeaders` is on **and** the socket peer is in `trustedProxies`; the first entry of host/proto lists is used.
   - Otherwise the connection's own `Host` header and scheme are used, and any browser-sent chain is dropped.
   - The socket peer is always appended to `x-forwarded-for`. The same rule applies to the details and handshake proxy, so a browser cannot choose the audience the API signs.
4. **Proxies details and handshake with `no-store`.**
5. **Refuses oversized routes.** The BFF handler answers `414 route_too_long` itself. This guard exists only under the BFF prefix: the module installs no global 414 guard, so your pages and other server routes are not affected.
6. **Fails closed.** A sealed request without a valid secret gets `503 misconfigured`, and an undecodable sealed carrier gets `400 invalid_payload`. The BFF answers both itself.
7. **Leaves excluded routes alone.** It never looks for a nonce on excluded routes, so plain multipart uploads to them keep working.

The query string is kept. Answers are passed through unchanged, including `x-sealcomms-envelope` and `x-sealcomms-error`. The BFF never opens or logs payloads.

Answers reach the browser with their wire headers (cookies keep working). The browser client shows the application **only** the headers sealed inside the envelope, never wire headers.

The API must list the BFF: `SEALCOMMS_BFF_CLIENTS=web`, `SEALCOMMS_BFF_SECRET_WEB=<same secret>`. It must also list the Nuxt server in `SEALCOMMS_TRUSTED_PROXIES`, both as BFF and for SSR requests, which carry the browser user's address in `x-forwarded-for`. Otherwise the API keys every user on the Nuxt server's address. With `SEALCOMMS_REQUIRE_ROUTE_SIGNATURE=true`, only the BFF can reach protected routes.

### Route allowlist on the API (`bff_routes`)

The API accepts a BFF-signed request only if the pair (browser route, API route) is in that client's `bff_routes` allowlist (spec 7.3.1). In production **every BFF client must have an entry**; a pair that is not listed is refused with `403 route_not_allowed`. With the built-in proxy, the browser path is `<prefix>/…` and the API path is the same path under the upstream. An example for the Laravel adapter (`config/sealcomms.php`), with upstream `http://api.internal/api`:

```php
'bff_routes' => [
    'web' => [
        ['browser' => 'POST /api/v1/auth/login',  'api' => 'POST /api/v1/auth/login'],
        ['browser' => '* /api/v1/notes',          'api' => '* /api/v1/notes'],
        ['browser' => 'GET /api/v1/notes/{id}',   'api' => 'GET /api/v1/notes/{id}'],
        ['browser' => 'POST /api/sealcomms/incidents', 'api' => 'POST /api/sealcomms/incidents'],
    ],
],
```

A `{name}` placeholder must capture the same segment on both sides. Add the session incident endpoint (`/sealcomms/incidents`) too, or the client's reports are refused. The playground's `server/routes/fake-api/[...path].ts` shows the same list for the fake API.

### Remapped exclusions

Exclusions are decided on the browser side, relative to the API base. If your BFF (built-in route, `forwardSealcommsRequest` or your own proxy) maps an excluded browser path to a *different* API path, the client sends plain a request that the API then treats as protected and refuses (`plain_body` / `missing_proof`). An example is `/public/hook` in the browser forwarded to `/v2/hooks/in`. Keep excluded routes at the same base-relative path on both sides, or make the API exclude, and publish, the path it actually receives.

### Troubleshooting

| Symptom | Cause |
| --- | --- |
| `503 misconfigured` from `/api/...`, warning `[sealcomms] BFF is not configured` in the server log | `NUXT_SEALCOMMS_BFF_CLIENT_ID` / `NUXT_SEALCOMMS_BFF_SECRET` missing or invalid in the **server process** (remember that `node .output/server/index.mjs` does not read `.env`). The warning appears at start and at most once a minute afterwards; it never prints the secret. |
| `400 route_signature` from the API, warning about `SEALCOMMS_BFF_SECRET_<ID>` | The secret is valid but different from the API's `SEALCOMMS_BFF_SECRET_<ID>`, or the id is not in `SEALCOMMS_BFF_CLIENTS`. Also check the clocks (NTP): the signature covers the minute. |
| `403 route_not_allowed` | The browser/API pair is missing from `bff_routes` for this client on the API. |
| `details_signature` / client stays `UNAVAILABLE` | Pins in the bundle do not match the API signing key, or the public host differs from what the API signs (`trustedProxies`, front proxy `Host`). Rebuild after changing pins. |
| `exclusion_not_published` | A route is in the client's `excludedRoutes` but not in what the API publishes as excluded (`published_exclusions`), or not in the build-time `publishedExclusions`; all must list it, relative to the API base (`/public/*`, not `/api/public/*`). |
| Browser refuses a route that SSR fetched in plain (or the other way round) | Not possible any more: both use the same rule. Check that no list repeats the base path; the build warns about it. |
| All users rate-limited together | Nuxt behind a reverse proxy without `trustForwardedHeaders` + `trustedProxies`: the API sees only the proxy's IP. |

### Adding authentication on the way

You can turn a session cookie into a bearer token, or add a gateway key, from a Nitro plugin:

```ts
// server/plugins/sealcomms-auth.ts
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook('sealcomms:bff:request', ({ event, headers }) => {
    const token = getCookie(event, 'session')
    if (token) headers.set('authorization', `Bearer ${token}`)
  })
})
```

The hook runs for forwarded routes. It does not run for the details or handshake proxy.

### Prefix clashes

The route is registered as `<prefix>/**`. Nitro normally matches your own, more specific `server/api/*` routes first, but sharing a prefix makes it unclear which code answers a path. If you keep your own API routes, give the BFF its own prefix, for example `bff: { prefix: '/bff' }`.

### Bring your own proxy

If you already have a proxy, set `bff: false`. These server utils stay auto-imported in Nitro:

```ts
// server/routes/gateway/[...path].ts
export default defineEventHandler(async (event) => {
  // Same rules as the built-in route, with your own path mapping:
  return forwardSealcommsRequest(event, { apiPath: `/v2/${getRouterParam(event, 'path')}` })
})

// Or sign only, and send the request yourself:
const signed = await signSealcommsRequest(event, { apiUrl: 'http://api.internal/api/v1/notes', apiMethod: 'GET' })
if (!signed.ok) return signed.response            // 503 misconfigured / 400 invalid_payload
await fetch('http://api.internal/api/v1/notes', { headers: signed.headers, body: signed.body })
```

Other utils: `useSealcommsSigner(event)` returns the `BffSigner` of `@santosalan/sealcomms/bff`, and `sealcommsBffSettings(event)` and `sealcommsPeer(event)` expose the settings and the connection values. For JSON bodies, `signSealcommsRequest` reads the body to find the nonce and returns it as `body`, so you forward exactly those bytes.

## Using it in the app

```ts
const sealcomms = useSealcomms()
sealcomms.state        // Ref<'UNKNOWN' | 'SECURE' | 'PLAIN' | 'UNAVAILABLE'>
sealcomms.hasSession   // Ref<boolean>
sealcomms.$fetch       // ofetch instance (also nuxtApp.$sealcommsFetch)
sealcomms.fetch        // fetch-compatible function
await sealcomms.download('/v1/files/7', { headers }, { filename: 'report.pdf' })
await sealcomms.logout() // after your API logout call
sealcomms.translate('sealcomms.unavailable')
sealcomms.client.value   // the SealcommsClient (browser only)
```

`useSealcommsFetch(url, options)` is `useFetch` over the sealed `$fetch`, with `server: false` forced.

To add the token on every request, create a derived instance:

```ts
const api = useNuxtApp().$sealcommsFetch.create({
  onRequest({ options }) { options.headers.set('authorization', `Bearer ${useAuth().token.value}`) },
})
```

### Errors

Mechanism failures reject with a `SealcommsError` (`code`, `messageKey`), which ofetch wraps as the `cause` of its `FetchError`. Use `sealcommsErrorOf(e)` (auto-imported) to get it. The user has already been notified through the notify hook.

Application statuses, such as 4xx bodies of your API, behave as usual: they are opened and given to ofetch, which throws its normal error for them. The sealed `$fetch` is created with `retry: 0`, because the client already retries where the spec allows it.

### Request bodies

Objects (ofetch, axios) are sent as JSON and arrive in the envelope `data`. Form bodies also arrive as `data`: `URLSearchParams`, form-urlencoded strings (what axios makes of `URLSearchParams`) and `FormData` without files are parsed with the bracket grammar (`tags[]`, `a[b]`). `FormData` with files becomes the multipart carrier.

Only explicit non-JSON, non-form types (`text/plain`, `text/csv`, `application/octet-stream`, …) and `Blob`/`ArrayBuffer` values are sent as **raw sealed bodies** with their media type (spec 9.3). A string without a content type is sent as `data` only if it is strict JSON. Otherwise it is refused locally with `invalid_body`, as is a declared JSON string that does not parse; set a `content-type` to send text. Field names `__proto__`, `constructor` and `prototype` are refused locally with `forbidden_field`.

Local refusals (no request is sent) include:
- `unsupported_method` (HEAD on protected routes);
- `route_too_long` and `invalid_query` (limits of the route and query grammar);
- `exclusion_not_published`;
- `forbidden_field`;
- `invalid_body` (untyped non-JSON string, invalid JSON string, form names outside the grammar).

They all reject with a `SealcommsError`; the body and field codes use the message key `sealcomms.generic`. Each is notified through `sealcomms:notify` (debounced) and passes unchanged through the axios adapter.

Use `sealcommsErrorOf(e)?.code` to tell them apart.

### axios

Interceptors cannot change the transport, so axios uses an adapter:

```ts
const api = axios.create({ adapter: createSealcommsAxiosAdapter(useSealcomms().fetch) })
await api.post('/v1/notes', { text: 'hello' }, { headers: { authorization: `Bearer ${token}` } })
```

Leave `baseURL` empty, or relative to the API base. Supported: `params`, `headers`, `data`, `responseType` (`json`, `text`, `blob`, `arraybuffer`, `stream`), `signal`, `withCredentials` and `validateStatus`. Errors look like axios errors (`isAxiosError`, `response`).

### Any other library

`useSealcomms().fetch` has the `fetch` signature, so you can pass it to ky, openapi-fetch, or anything else that accepts a custom fetch.

## Hooks

Register them in a client plugin:

```ts
export default defineNuxtPlugin((nuxtApp) => {
  // Clear your own auth when the Sealcomms session ends (missing key, key rotation, logout).
  nuxtApp.hook('sealcomms:session-end', (ctx) => {
    useAuth().clear()
    // ctx.redirect = false       // stay on the page, or
    // ctx.redirect = '/signin'   // go somewhere else (default: loginPath)
  })
  // Headers for the mechanism's own session requests (incident reports).
  nuxtApp.hook('sealcomms:session-headers', (ctx) => {
    ctx.headers.authorization = `Bearer ${useAuth().token.value}`
  })
  // Show notices with your UI library (debounced 3 s by the client).
  nuxtApp.hook('sealcomms:notify', ({ key, text }) => toast.add({ title: text }))
  nuxtApp.hook('sealcomms:state', ({ state }) => console.debug('transport', state))
  // Anything else, including functions: storage adapter, logger, translate...
  nuxtApp.hook('sealcomms:client-options', (options) => { options.logger = myLogger })
})
```

The client is created after all plugins have run, so hooks registered in your plugins are always in place.

## i18n

Message keys are `sealcomms.unavailable`, `.clock`, `.session_ended`, `.state_changed`, `.throttled`, `.file`, `.download_unsupported`, `.generic` and `.close`. They are resolved in this order:

1. With `@nuxtjs/i18n` (or anything that provides `$i18n.t/te`), a key that exists in the current locale is translated:
   ```json
   { "sealcomms": { "unavailable": "Serviço temporariamente indisponível." } }
   ```
2. Otherwise `messages` from the module options.
3. Otherwise the English defaults.

The module works the same without `@nuxtjs/i18n`.

## Downloads and the service worker

The script from `@santosalan/sealcomms` is served at `/sealcomms-download-sw.js` (configurable) with these headers:
- `service-worker-allowed: /__sealcomms-download/`
- `cache-control: no-cache`
- `x-content-type-options: nosniff`

After a login, the client registers it with scope `/__sealcomms-download/`. This happens only in a secure context; `localhost` counts. Downloads then stream to disk, and the worker is unregistered when the session ends.

Without the worker, `download()` assembles the file in memory and saves it through a temporary link (`save: false` gives you the `Blob`). The scope is fixed by the shipped script. Requests that reach the server inside it get a plain `404`, never a rendered page.

## SSR notes

- **No crypto or storage on the server.** The client and its keys exist only in the browser. The SSR plugin exposes the same API with `state = 'UNKNOWN'`, `client = null` and `ssr = true`.
- **Nothing on the API goes out in plain from SSR unless it is excluded on both sides (N7).** A server-side request to the API origin is sent in plain only when its path matches the local `excludedRoutes` **and** the build-time `publishedExclusions`. Mechanism endpoints are the only other exception. Every other request to the API origin is handled as follows:
  - With `ssr: 'throw'` (default), it rejects with `SealcommsError('unavailable')`.
  - With `ssr: 'skip'`, it resolves empty (HTTP 204, `undefined` data).
- **SSR requests carry the user's address (F4).** Plain SSR requests to the API send the browser user's address in `x-forwarded-for`, per section 10. That address is the socket peer of the Nuxt server, or the chain of a trusted front proxy (`trustForwardedHeaders` + `trustedProxies`). Host and scheme follow the same rule.
  - With the built-in BFF, the request stays inside the server process. A single-use marker (`x-sealcomms-nuxt-internal`) tells the BFF to keep these values:
    - it is a random nonce registered in-process for this one request and bound to the exact forwarding values it vouches for;
    - it expires after 10 s and is consumed on first use;
    - it is stripped before anything goes upstream, and a Nitro `request` hook removes it from every route other than the BFF.

    A copied or leaked marker is therefore worthless.
  - The Nuxt server must be in the API's `SEALCOMMS_TRUSTED_PROXIES`, or the API ignores the header.
- Routes allowed by that rule, and other origins, go through normally, with the request's cookies, through Nitro's event fetch. In the browser the client additionally requires the route in the verified `excluded_routes` of the details answer (and, when set, in `publishedExclusions`).
- **Fetch protected data on the client.** Use `useSealcommsFetch`, `useFetch(..., { server: false })`, or `onMounted`. With `ssr: 'skip'` and a plain `useFetch`, the empty SSR result is reused after hydration and not fetched again.
- The client starts on `app:mounted`, so the first render on the client matches the server (`UNKNOWN`).

## Security notes

- **TLS is still required.** The pinned keys travel with your JavaScript, and an attacker without TLS can replace both the keys and the code.
- **Pin your signing keys** (current and next). Without pins and outside dev mode, the client stays `UNAVAILABLE` rather than trusting unsigned answers. `dev` is ignored in production builds.
- **The BFF that serves the page is in the trusted base (spec 2.4).** When the same Nuxt server serves the HTML/JS and acts as BFF, whoever controls that server can serve code with other pins, or code that leaks the binding key and plaintext. Sealcomms then protects against everything except a compromise of that server. The module therefore inlines the pins at **build time**; they are not in `runtimeConfig.public` and no `NUXT_PUBLIC_*` variable changes them at start. `allowRuntimePins: true` re-enables a run-time override and gives this property up (it logs a warning in the build and in the browser). To keep a BFF compromise out of scope:
  - build once and deploy an immutable artifact (pins are part of it);
  - serve the client assets from a separate origin or artifact store whose integrity is protected independently, with Subresource Integrity on scripts;
  - set a strict Content Security Policy with nonces or hashes, without inline scripts or foreign script sources (for example with `nuxt-security`).
  Without these measures, treat the Nuxt server as part of the trusted computing base.
- **Keep the BFF secret in the server environment.** `NUXT_SEALCOMMS_*` values are private runtime config: they are never sent to the browser or put in the payload. The module warns when a secret is written in `nuxt.config`. Its private config (`bffSecret`, `upstream`) is never placed under `public`.
- **Forwarded headers:** keep `trustForwardedHeaders` off unless a proxy you control sets these headers, and list that proxy in `trustedProxies`. Otherwise the BFF uses the `Host` header and the connection scheme, and sends the socket peer as `x-forwarded-for`, dropping any browser-sent chain.
- **Behind a reverse proxy, turn the trust on.** When Nuxt runs behind nginx, a load balancer or a platform router, set `trustForwardedHeaders: true` and `trustedProxies` to that proxy's addresses (`NUXT_SEALCOMMS_TRUSTED_PROXIES=10.0.0.0/8`). Otherwise the socket peer is always the proxy, and the API sees every user with the same client IP. All users then share one rate key: one user's handshakes or reports can lock everyone out. They also share one IP in incidents. Your front proxy must also preserve the public `Host`, including a non-default port: the API signs that audience and the browser checks it against `location.host`.
- **Reverse proxy:** strip `x-sealcomms-*` route headers from browser requests, do not cache `/api/sealcomms/details` or `/api/sealcomms/handshake`, and keep `x-sealcomms-proof` and request bodies out of access logs. The module logs neither.
- **Storage:** with `bindingStorage: 'auto'`, the binding key is wrapped with a non-extractable AES-GCM key in IndexedDB when possible, and kept beside your token otherwise. This protects copies of storage, not against script running in the page (XSS).
- **Session end:** on `missing_key`, on a transport key rotation or on logout, the binding, the snapshot and the wrapping key are cleared. Your `sealcomms:session-end` hook should clear your own token too.

## Development

```bash
npm install           # needs SSH access to github:Sealcomms/sealcomms-js; runs the build (prepare)
npm run dev:link-core # optional: use a sibling ../sealcomms-js checkout instead (not saved)
npm run dev:prepare   # stub build + types
npm run dev           # playground at http://localhost:3000 (login: any email, password "secret")
npm test              # vitest: unit, Nuxt runtime (happy-dom) and e2e against the built playground
npm run test:types
npm run build         # dist/ via @nuxt/module-builder
```

The playground's `server/fake/api.ts` is a tiny in-memory Sealcomms API built on `@santosalan/sealcomms/core`. It runs in the same Nitro app at `/fake-api`, and the BFF at `/api` forwards to it with route signatures required. It is demo code with demo keys, not a server implementation.

The core package is a git dependency pinned to a commit SHA (`github:Sealcomms/sealcomms-js#5189873c481127e888e85aff2a658cee271afdff`, its `v1.0.0-beta.4`) while it is private; switch to a version range once it is published. No lockfile is committed for the same reason. To develop against a local checkout of the core in `../sealcomms-js`, run `npm run dev:link-core` after `npm install` (or instead of it, when GitHub is not reachable, with an existing `node_modules`). It links the folder without changing `package.json`; run it again after every `npm install`. This is for module development only; apps use the recipe in "Install from local checkouts".

Points found in the core package while building this module are listed in [CORE-FEEDBACK.md](CORE-FEEDBACK.md).

## License

MIT © Alan Santos. See [LICENSE](LICENSE).
