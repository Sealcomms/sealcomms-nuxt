// Playground auth: a bearer token in localStorage, the same scope as the Sealcomms session record.
const KEY = 'playground.token'

export function useAuth() {
  const token = useState<string | null>('playground:token', () => null)
  if (import.meta.client && token.value === null) token.value = localStorage.getItem(KEY)
  return {
    token,
    set(value: string) {
      token.value = value
      localStorage.setItem(KEY, value)
    },
    clear() {
      token.value = null
      if (import.meta.client) localStorage.removeItem(KEY)
    },
  }
}
