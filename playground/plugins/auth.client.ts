// Host side of the integration: the bearer token for session requests, and clearing it on session end.
export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('sealcomms:session-headers', (ctx) => {
    const { token } = useAuth()
    if (token.value) ctx.headers.authorization = `Bearer ${token.value}`
  })
  nuxtApp.hook('sealcomms:session-end', () => {
    useAuth().clear()
  })
  nuxtApp.hook('sealcomms:notify', ({ text }) => {
    useState<string>('playground:notice').value = text
  })
})
