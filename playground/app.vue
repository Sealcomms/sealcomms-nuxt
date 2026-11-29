<template>
  <div style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem">
    <h1>Sealcomms playground</h1>
    <p>Transport: <strong data-testid="state">{{ state }}</strong> · Session: <strong>{{ hasSession ? 'yes' : 'no' }}</strong></p>
    <p v-if="notice" style="color: #a33">{{ notice }}</p>
    <nav style="display: flex; gap: 1rem">
      <NuxtLink to="/">Notes</NuxtLink>
      <NuxtLink to="/login">Login</NuxtLink>
      <NuxtLink to="/ssr">SSR guard</NuxtLink>
    </nav>
    <NuxtPage />
  </div>
</template>

<script setup lang="ts">
const { state, hasSession } = useSealcomms()
const notice = useState<string>('playground:notice', () => '')
</script>
