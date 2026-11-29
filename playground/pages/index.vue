<template>
  <div>
    <h2>Notes (sealed GET / POST)</h2>
    <p v-if="!auth.token.value">Not logged in. <NuxtLink to="/login">Login</NuxtLink></p>
    <template v-else>
      <ul>
        <li v-for="n in notes" :key="n.id">{{ n.text }}</li>
      </ul>
      <form @submit.prevent="add">
        <input v-model="text" placeholder="New note">
        <button type="submit">Add</button>
      </form>
      <p>
        <button @click="download">Download report (sealed segments)</button>
        <button @click="logout">Logout</button>
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
interface Note { id: number, text: string }
const auth = useAuth()
const sealcomms = useSealcomms()
const notes = ref<Note[]>([])
const text = ref('')

async function load() {
  if (!auth.token.value) return
  const res = await useApi()<{ data: Note[] }>('/v1/notes')
  notes.value = res.data
}

async function add() {
  await useApi()('/v1/notes', { method: 'POST', body: { text: text.value } })
  text.value = ''
  await load()
}

async function download() {
  await sealcomms.download('/v1/files/report', { headers: { authorization: `Bearer ${auth.token.value}` } })
}

async function logout() {
  await sealcomms.logout()
}

onMounted(() => {
  load().catch(() => undefined)
})
</script>
