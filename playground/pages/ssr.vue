<template>
  <div>
    <h2>SSR guard</h2>
    <p>Protected request during SSR: <code data-testid="protected">{{ protectedResult }}</code></p>
    <p>Excluded request during SSR: <code data-testid="excluded">{{ excludedResult }}</code></p>
    <p>User address the API saw: <code data-testid="forwarded">{{ forwardedFor }}</code></p>
    <p>Internal marker reached the API: <code data-testid="marker">{{ excluded?.internal_marker ? 'yes' : 'no' }}</code></p>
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
const { data: excluded } = await useAsyncData('ssr-excluded', () => useSealcomms().$fetch<{ plain: boolean, path: string, forwarded_for: string | null, internal_marker: boolean }>('/public/ping'))
const excludedResult = computed(() => (excluded.value?.plain ? `plain ${excluded.value.path}` : 'unexpected'))
const forwardedFor = computed(() => excluded.value?.forwarded_for ?? 'none')
</script>
