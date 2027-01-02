<script setup lang="ts">
import { computed, ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { memoryUsage, NOTE_MAX, noteText } from '#shared/utils/memory'
import { invalidate } from '~/composables/useLiveTopics'
import { useNotes, type Note } from '~/composables/useNotes'
import { useToastError } from '~/composables/useToastError'
import { errMsg } from '~/utils/dashboard'
import { noteSource } from '~/utils/memory'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KIconButton from '~/components/KIconButton.vue'
import KMemoryNote from '~/components/KMemoryNote.vue'
import KMemoryNoteRow from '~/components/KMemoryNoteRow.vue'
import KPanel from '~/components/KPanel.vue'
import KProgressRing from '~/components/KProgressRing.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'
import { UInput } from '#components'

const props = defineProps<{
  // The API path of the Knecht or the project.
  owner: string
  empty: string
  deleteDescription: string
}>()
const toastError = useToastError()

const { data: notes, error, refresh } = await useNotes(props.owner)
const query = ref('')
const editing = ref<number | null>(null)
const visible = computed(() => {
  const words = query.value.toLowerCase().split(/\s+/)
  // A note stays while it is edited, even when its new text no longer matches.
  return notes.value.toReversed().filter(n => n.id === editing.value || words.every(w => `${n.text} ${noteSource(n)}`.toLowerCase().includes(w)))
})
const usage = computed(() => memoryUsage(notes.value))
const tooLong = computed(() => notes.value.filter(n => n.text.length > NOTE_MAX).length)

const draft = ref('')
const writing = ref(false)
const addError = ref('')
// An error stays at its note, the panel only tells that it saves.
const saveState = ref<'idle' | 'saving' | 'saved' | 'error'>('idle')
// A new note stands in the list from the start, so nothing moves when the saved one arrives.
const sent = ref<{ text: string, after: number }[]>([])
const arriving = computed(() => sent.value.filter(s => !notes.value.some(n => n.id > s.after && n.text === s.text)).toReversed())
async function add() {
  const text = noteText(draft.value)
  if (!text) return
  const note = { text, after: Math.max(0, ...notes.value.map(n => n.id)) }
  sent.value = [...sent.value, note]
  draft.value = ''
  addError.value = ''
  query.value = ''
  saveState.value = 'saving'
  try {
    await $fetch(`${props.owner}/notes`, { method: 'POST', body: { text } })
    saveState.value = 'saved'
    await invalidate(liveTopics.notes)
  }
  catch (e) {
    saveState.value = 'error'
    draft.value ||= text
    addError.value = errMsg(e, 'Could not add the note.').replace('text: ', '')
    writing.value = true
  }
  finally {
    sent.value = sent.value.filter(s => s.text !== note.text || s.after !== note.after)
  }
}
function onPlus() {
  add()
  writing.value = true
}
function onLeave() {
  writing.value = false
  add()
}
function discard() {
  draft.value = ''
  addError.value = ''
  writing.value = false
}

const doomed = ref<Note | null>(null)
const confirming = computed({
  get: () => !!doomed.value,
  set: (open) => {
    if (!open) doomed.value = null
  },
})
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await $fetch(`${props.owner}/notes/${doomed.value!.id}`, { method: 'DELETE' })
    doomed.value = null
    await invalidate(liveTopics.notes)
  }
  catch (e) {
    toastError('Could not delete the note', e)
  }
  finally {
    deleting.value = false
  }
}
</script>

<template>
  <KPanel
    title="Memory"
    icon="i-lucide-brain"
    :pad="0"
    class="flex max-h-[calc(50dvh+5.5rem)] flex-col [&>.k-panel-body]:flex [&>.k-panel-body]:min-h-0 [&>.k-panel-body]:flex-col"
  >
    <template #action>
      <KSaveStatus
        v-if="saveState !== 'error'"
        :state="saveState"
      />
      <span
        v-if="tooLong"
        class="ms-3 text-xs text-warning"
      >{{ tooLong }} too long</span>
      <span
        v-if="usage > 0.5"
        class="ms-3 flex items-center gap-2 text-xs tabular-nums text-muted"
      >
        {{ Math.ceil(usage * 100) }}% full
        <KProgressRing
          :value="usage"
          :tone="usage > 0.8 ? 'warning' : 'primary'"
        />
      </span>
    </template>

    <div
      v-if="$slots.settings"
      class="border-b border-muted px-5 py-3.5"
    >
      <slot name="settings" />
    </div>
    <KEmptyState
      v-if="error"
      icon="i-lucide-brain"
      action-label="Try again"
      @action="refresh()"
    >
      Could not load the memory.
    </KEmptyState>
    <template v-else>
      <div class="flex items-center gap-2 border-b border-muted py-1.5 ps-2.5 pe-1.5">
        <UInput
          v-model="query"
          icon="i-lucide-search"
          placeholder="Search notes…"
          aria-label="Search notes"
          size="sm"
          variant="none"
          class="min-w-0 flex-1"
        />
        <KIconButton
          icon="i-lucide-square-pen"
          label="Add note"
          @mousedown.prevent
          @click="onPlus"
        />
      </div>
      <div
        v-if="writing || arriving.length || visible.length"
        class="k-scrollbar-slim overflow-y-auto"
      >
        <KMemoryNoteRow
          v-if="writing"
          v-model="draft"
          label="New note"
          placeholder="The tests need a database."
          :autofocus="!addError"
          :error="addError"
          @update:model-value="addError = ''"
          @enter="onLeave"
          @blur="onLeave"
          @delete="discard"
          @keydown.esc="discard"
        />
        <KMemoryNoteRow
          v-for="note in arriving"
          :key="`${note.after}-${note.text}`"
          :model-value="note.text"
          label="Note"
          inert
        />
        <KMemoryNote
          v-for="note in visible"
          :key="note.id"
          :owner="owner"
          :note="note"
          @delete="doomed = note"
          @state="saveState = $event"
          @focusin="editing = note.id"
          @focusout="editing = null"
        />
      </div>
      <KEmptyState
        v-else
        class="px-5 py-3"
      >
        {{ notes.length ? 'No note matches.' : empty }}
      </KEmptyState>

      <KConfirmModal
        v-model:open="confirming"
        title="Delete this note?"
        :description="deleteDescription"
        :detail="doomed?.text ?? ''"
        :loading="deleting"
        @confirm="remove"
      />
    </template>
  </KPanel>
</template>
