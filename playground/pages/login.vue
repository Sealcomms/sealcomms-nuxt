<template>
  <form @submit.prevent="login">
    <h2>Login (sealed handshake route)</h2>
    <p><input v-model="email" type="email" placeholder="email"></p>
    <p><input v-model="password" type="password" placeholder="password (secret)"></p>
    <button type="submit">Login</button>
    <p v-if="message">{{ message }}</p>
  </form>
</template>

<script setup lang="ts">
const email = ref('user@example.test')
const password = ref('secret')
const message = ref('')
const auth = useAuth()

async function login() {
  message.value = ''
  try {
    const res = await useApi()<{ token: string }>('/v1/auth/login', { method: 'POST', body: { email: email.value, password: password.value } })
    auth.set(res.token)
    await navigateTo('/')
  }
  catch (e) {
    const err = sealcommsErrorOf(e)
    message.value = err ? useSealcomms().translate(err.messageKey) : 'Login failed'
  }
}
</script>
