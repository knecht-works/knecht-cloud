<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { NOTE_MAX } from '#shared/utils/memory'
import { sessionWorkspacePath } from '#shared/utils/routes'
import { invalidate } from '~/composables/useLiveTopics'
import type { Note } from '~/composables/useNotes'
import { useSavedField } from '~/composables/useSavedField'
import { NOTE_ORIGIN_LABELS } from '~/utils/memory'
import KLink from '~/components/KLink.vue'
import KMemoryNoteRow from '~/components/KMemoryNoteRow.vue'

const props = defineProps<{ owner: string, note: Note }>()
const emit = defineEmits<{ delete: [], state: [state: 'idle' | 'saving' | 'saved' | 'error'] }>()

const text = useSavedField(computed(() => props.note.text), 'text', async (value) => {
  await $fetch(`${props.owner}/notes/${props.note.id}`, { method: 'PATCH', body: { text: value } })
  await invalidate(liveTopics.notes)
})
watch(() => text.state, state => emit('state', state))
// A note that no longer matches the search goes away while it saves.
onBeforeUnmount(() => {
  if (text.state === 'saving') emit('state', 'idle')
})

const blur = () => (document.activeElement as HTMLElement | null)?.blur()
</script>

<template>
  <KMemoryNoteRow
    v-model="text.value"
    label="Note"
    :error="text.state === 'error' ? text.error || 'Not saved' : undefined"
    @enter="blur"
    @delete="emit('delete')"
  >
    <span
      v-if="text.state !== 'error' && text.value.length > NOTE_MAX"
      class="text-xs text-warning"
    >Longer than {{ NOTE_MAX }} characters. Shorten or split it.</span>
    <span
      v-if="note.origin"
      class="text-xs text-muted"
    >
      Learned in <KLink
        v-if="note.projectId && note.sessionId"
        :to="sessionWorkspacePath(note.projectId, note.sessionId)"
      >{{ NOTE_ORIGIN_LABELS[note.origin] }}</KLink>
      <template v-else>{{ NOTE_ORIGIN_LABELS[note.origin] }}</template>{{ note.projectName ? `, ${note.projectName}` : '' }}
    </span>
  </KMemoryNoteRow>
</template>
