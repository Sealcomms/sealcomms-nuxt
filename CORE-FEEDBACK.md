# Feedback on `@santosalan/sealcomms` (sealcomms-js)

Gaps found while building the Nuxt module on the JavaScript package. None of them blocks the module; each entry lists the workaround used here.

Status with `sealcomms-js` for spec draft 1.3.0:

| Item | Status |
| --- | --- |
| 4 | Resolved: `/core` exports `PathPatternList`, `compilePattern`, `matchPattern` and `isValidPattern`, and the module now uses them. |
| 5 | Resolved: `forwardedFrom` / `forwardRequest` / `proxyMechanismEndpoint` take a `trust` option, and the module passes `trustForwardedHeaders`, `trustedProxies` and the socket peer. |
| 7 | Partly resolved: `segmentBounds` and `checkManifest` exist, but the details and handshake answers are still assembled by hand. |
| 1, 2, 3, 6, 8 | Open. |

New in 1.3.0:

## 9. Relative-path exclusions are matched only locally

The client matches published `excluded_routes` against the full browser path only. The local list is matched against both the full path and the path relative to `apiBase`. A host that writes `excludedRoutes: ['/public/*']` behind the BFF prefix `/api` therefore has to ask the API to publish `/api/public/*`. The API sees `/public/*` under its own mount, so the two lists are written differently.

**Workaround:** documented in the README (troubleshooting, `exclusion_not_published`) and shown in the playground (`publishedExclusions: ['/api/public/*']`).

**Suggestion:** say in NOTES 2.5 that published exclusions are browser-facing paths, and give an example of an API behind a BFF prefix.

## 1. The shipped service worker script has a fixed scope

`sealcomms-download-sw.js` calls `installDownloadWorker(self)` with the default scope `/__sealcomms-download/`. A host that wants another scope has to bundle its own worker entry.

**Workaround:** the module serves the shipped script at a configurable path, always with `service-worker-allowed: /__sealcomms-download/`, and keeps the scope fixed.

**Suggestion:** derive the scope from `self.registration.scope` in the shipped entry, so the page-side `scope` option is enough.

## 2. No notification when a session starts

The client calls `onSessionEnd`, but nothing tells the host that a login stored a binding.

**Workaround:** the module reads `client.hasSession` after every `fetch`/`download` to update its reactive state and to register the download worker after a login.

**Suggestion:** add an `onSessionStart({ snapshot })` option.

## 3. `attachDownloadController` cannot be undone

Each call pushes a hook onto `client.sessionEndHooks`, and nothing removes it. Registering the worker again after a new login therefore adds another hook. The old hooks only unregister an old registration, so this is harmless, but the list grows for long-lived pages.

**Workaround:** the module registers the worker at most once per session.

**Suggestion:** return a detach function, or replace the previous controller's hook.

## 4. Route classification needs a client instance

`RouteMatcher` and `globToRegExp` are not exported. `isOutside` is private, and building a `SealcommsClient` on the server is not possible: it needs `audience`, storage and fetch. The SSR guard (is this request protected?) and the BFF `excluded` decision both need the client's glob semantics.

**Workaround:** the module reimplements the same rules in `runtime/shared.ts`:
- `*` matches anything.
- A glob matches the full path, or the path relative to the base.
- A trailing slash is tolerated.
- Mechanism endpoints are outside the mechanism.

**Suggestion:** export a pure `isProtectedRoute({ apiBase, endpoints, excludedRoutes }, url)` from `/core` or `/client`. The BFF could use the same helper for its `excluded` callback.

## 5. `forwardedFrom` always trusts incoming `x-forwarded-*`

`forwardRequest` and `proxyMechanismEndpoint` default to `forwardedFrom(request)`, which takes `x-forwarded-host/proto/for` from the incoming request whenever they are present. A BFF exposed directly to browsers (no front proxy) lets a browser choose the audience the API signs, and its own client IP.

**Workaround:** unless `trustForwardedHeaders` is on, the module removes these headers from the request and passes explicit values taken from the connection: the `Host` header, the scheme and the socket address. The headers removed are `x-forwarded-*`, `forwarded` and `x-real-ip`.

**Suggestion:** add a `trustForwarded: boolean` option (default `false`) to `forwardRequest`, `proxyMechanismEndpoint` and `prepareApiHeaders`, or document the default loudly.

## 6. `proxyMechanismEndpoint` has no header hook

`forwardRequest` accepts `transformHeaders`, but the details/handshake proxy does not. A host that must add an upstream gateway key or similar to every API call cannot do it there.

**Workaround:** none needed for the module itself. The Nitro hook `sealcomms:bff:request` only covers forwarded routes, and the README says so.

**Suggestion:** accept `transformHeaders` in `proxyMechanismEndpoint` too.

## 7. JavaScript servers must assemble details and handshake answers by hand

`/core` has the primitives (`detailsMessage`, `handshakeMessage`, `signDetached`, `keyId`, `sealResponse`, `openRequestPayload`, `checkRoute`). It has no responder that builds the 5.1 / 5.2 bodies or runs the 7.1 pipeline. The playground's fake API (`playground/server/fake/api.ts`) builds these by hand, as the package's own test server does.

**Suggestion:** a small `/server` entry with `detailsAnswer(config, audience, now)`, `issueHandshake(store, ...)` and `openProtectedRequest(...)`. This would make Node/Nitro APIs possible without copying test code.

## 8. Errors wrapped by HTTP libraries

ofetch wraps a rejected `fetch` in a `FetchError` whose `cause` is the `SealcommsError`. `isSealcommsError` does not look at `cause`.

ofetch also retries GET requests once when `fetch` throws, so a refused sealed request would be attempted twice.

**Workaround:**
- The module's `$fetch` instance uses `retry: 0`.
- The module exports `sealcommsErrorOf(e)`, which walks the `cause` chain.

**Suggestion:** let `isSealcommsError` (or a new `findSealcommsError`) follow `cause`. Mention the ofetch retry in the README.
