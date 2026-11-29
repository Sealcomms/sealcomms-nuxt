<template>
  <div>
    <h2>SSR guard</h2>
    <p>Protected request during SSR: <code data-testid="protected">{{ protectedResult }}</code></p>
    <p>Excluded request during SSR: <code data-testid="excluded">{{ excludedResult }}</code></p>
  </div>
</template>

<script setup lang="ts">
// Runs on the server for the first load: the protected call is refused, the excluded one goes through.
const { data: protectedResult } = await useAsyncData('ssr-protected', async () => {
  try {
    await useSealcomms().$fetch('/v1/notes')
    return import.meta.server ? 'sent (unexpected)' : 'sent from the browser'
  }
  catch (e) {
    const err = sealcommsErrorOf(e)
    return err ? `refused: ${err.code}` : 'failed'
  }
})
const { data: excludedResult } = await useAsyncData('ssr-excluded', async () => {
  const res = await useSealcomms().$fetch<{ plain: boolean, path: string }>('/public/ping')
  return res.plain ? `plain ${res.path}` : 'unexpected'
})
</script>
