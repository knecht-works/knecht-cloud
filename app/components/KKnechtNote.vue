<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import type { KnechtNote } from '~/composables/useKnechtNotes'
import { invalidate } from '~/composables/useLiveTopics'
import { useSavedField } from '~/composables/useSavedField'
import KKnechtNoteRow from '~/components/KKnechtNoteRow.vue'

const props = defineProps<{ note: KnechtNote }>()
const emit = defineEmits<{ delete: [], state: [state: 'idle' | 'saving' | 'saved' | 'error'] }>()

const text = useSavedField(computed(() => props.note.text), 'text', async (value) => {
  await $fetch(`/api/knechte/${props.note.knechtId}/notes/${props.note.id}`, { method: 'PATCH', body: { text: value } })
  await invalidate(liveTopics.knechtNotes)
})
watch(() => text.state, state => emit('state', state))
// A note that no longer matches the search goes away while it saves.
onBeforeUnmount(() => {
  if (text.state === 'saving') emit('state', 'idle')
})

const blur = () => (document.activeElement as HTMLElement | null)?.blur()
</script>

<template>
  <KKnechtNoteRow
    v-model="text.value"
    label="Note"
    :error="text.state === 'error' ? text.error || 'Not saved' : undefined"
    @enter="blur"
    @delete="emit('delete')"
  />
</template>
