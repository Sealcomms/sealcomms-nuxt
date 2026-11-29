import type { SealcommsNuxt } from '../types'
import { useFetch, useNuxtApp } from '#imports'

/** The Sealcomms integration: state, sealed fetch, downloads and logout. */
export function useSealcomms(): SealcommsNuxt {
  return useNuxtApp().$sealcomms as SealcommsNuxt
}

/**
 * `useFetch` over the sealed `$fetch`, always on the client (`server: false`): protected requests are
 * never sent during SSR.
 */
export const useSealcommsFetch: typeof useFetch = ((url: unknown, options: Record<string, unknown> = {}, autoKey?: string) => {
  const nuxtApp = useNuxtApp()
  const opts = { ...options, server: false, $fetch: (nuxtApp.$sealcomms as SealcommsNuxt).$fetch }
  const call = useFetch as (u: unknown, o: Record<string, unknown>, k?: string) => unknown
  return autoKey === undefined ? call(url, opts) : call(url, opts, autoKey)
}) as typeof useFetch
