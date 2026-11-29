// Sealed $fetch with the bearer token added on every request.
export function useApi() {
  const { $sealcommsFetch } = useNuxtApp()
  return $sealcommsFetch.create({
    onRequest({ options }) {
      const { token } = useAuth()
      if (token.value) options.headers.set('authorization', `Bearer ${token.value}`)
    },
  })
}
