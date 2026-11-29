// Public types of the Nuxt integration.
import type { Ref, ShallowRef } from 'vue'
import type {
  DetailsDecision,
  DownloadResult,
  MessageKey,
  SealcommsClient,
  SealcommsClientOptions,
  SealcommsRequestInit,
  SecureFetch,
  SessionEndReason,
  TransportState,
} from '@santosalan/sealcomms'

export interface SealcommsDownloadOptions {
  /** Use the download service worker when registered. Default true. */
  serviceWorker?: boolean
  /** Save an in-memory result through a temporary link. Default true. */
  save?: boolean
  /** File name for the saved file; defaults to the name sent by the server. */
  filename?: string
}

export interface SealcommsNuxt {
  /** The browser client; null during SSR and before it is created. */
  readonly client: Readonly<ShallowRef<SealcommsClient | null>>
  readonly state: Readonly<Ref<TransportState>>
  readonly hasSession: Readonly<Ref<boolean>>
  /** True on the server: protected requests are refused or skipped there. */
  readonly ssr: boolean
  /** fetch-compatible sealed fetch. */
  fetch: SecureFetch
  /** ofetch instance (`$fetch` API) over the sealed fetch. */
  $fetch: typeof globalThis.$fetch
  download: (input: string | URL, init?: SealcommsRequestInit, options?: SealcommsDownloadOptions) => Promise<DownloadResult>
  /** Ends the mechanism session (binding, snapshot, wrapping key) and runs the session-end flow. */
  logout: () => Promise<void>
  /** Creates the client and loads the first details answer. Idempotent. */
  start: () => Promise<SealcommsClient | null>
  refresh: () => Promise<DetailsDecision | null>
  translate: (key: MessageKey) => string
}

export interface SealcommsSessionEndContext {
  reason: SessionEndReason
  /** Page to navigate to afterwards; set to false to stay, or another path. */
  redirect: string | false
}

export interface SealcommsHooks {
  /** Before the client is created: adjust options (functions allowed: storage, translate, ...). */
  'sealcomms:client-options': (options: SealcommsClientOptions) => void | Promise<void>
  /** A notice for the user (debounced 3 s by the client). */
  'sealcomms:notify': (notice: { key: MessageKey, text: string }) => void | Promise<void>
  'sealcomms:state': (change: { state: TransportState, decision: DetailsDecision | null }) => void | Promise<void>
  /** The session ended: clear the host authentication here. */
  'sealcomms:session-end': (ctx: SealcommsSessionEndContext) => void | Promise<void>
  /** Headers for the mechanism's own session requests (incident reports), e.g. the bearer token. */
  'sealcomms:session-headers': (ctx: { headers: Record<string, string> }) => void | Promise<void>
}

declare module 'nuxt/app' {
  interface RuntimeNuxtHooks extends SealcommsHooks {}
}
