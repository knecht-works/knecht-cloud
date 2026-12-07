<script setup lang="ts">
import { CLEAR_COMMAND, COMPACT_COMMAND } from '#shared/utils/followup'
import type { ChatTurn } from '~/composables/useSessionTranscript'
import { chatTimestamp, displayPrompt } from '~/utils/chat'
import { computed, ref } from 'vue'
import ChatComark from '~/components/chat/Comark'
import KChatTranscript from '~/components/KChatTranscript.vue'
import { UButton, UChatMessage, UIcon } from '#components'

const props = defineProps<{
  turn: ChatTurn
  continued: ChatTurn[]
  waiting: boolean
  avatar: { src?: string, alt: string }
}>()

const emit = defineEmits<{
  copy: [text: string]
  edit: [turn: ChatTurn, queued: boolean]
  resend: [turn: ChatTurn]
  remove: [turn: ChatTurn]
  retry: [turn: ChatTurn]
}>()

const isWorkflow = computed(() => props.turn.origin === 'workflow')
const isLongWorkflowPrompt = computed(() => isWorkflow.value
  && (props.turn.prompt.length > 280 || props.turn.prompt.split('\n').length > 5))
const expanded = ref(false)

const showsReply = computed(() => !props.waiting && !(props.turn.optimistic && props.turn.status === 'failed'))
const activeReply = computed(() => props.continued.at(-1) ?? props.turn)

function replyText(turn: ChatTurn): string {
  return turn.items.filter(i => i.type === 'message').map(i => i.text).join('\n\n').trim()
}

const userActions = computed(() => {
  const { turn } = props
  if (turn.prompt === CLEAR_COMMAND || turn.prompt === COMPACT_COMMAND) return undefined
  if (isWorkflow.value) return [{ icon: 'i-lucide-copy', label: 'Copy', onClick: () => emit('copy', turn.prompt) }]
  if (props.waiting) {
    return [
      { icon: 'i-lucide-copy', label: 'Copy', onClick: () => emit('copy', displayPrompt(turn.prompt)) },
      { icon: 'i-lucide-pencil', label: 'Edit', onClick: () => emit('edit', turn, true) },
      { icon: 'i-lucide-trash-2', label: 'Delete', onClick: () => emit('remove', turn) },
    ]
  }
  return [
    { icon: 'i-lucide-copy', label: 'Copy', onClick: () => emit('copy', displayPrompt(turn.prompt)) },
    { icon: 'i-lucide-pencil', label: 'Edit and resend', onClick: () => emit('edit', turn, false) },
    { icon: 'i-lucide-rotate-ccw', label: 'Resend', onClick: () => emit('resend', turn) },
  ]
})

const assistantActions = computed(() => {
  const turn = activeReply.value
  const text = replyText(turn)
  const actions = [
    ...(text ? [{ icon: 'i-lucide-copy', label: 'Copy reply', onClick: () => emit('copy', text) }] : []),
    ...(turn.status === 'failed' && !turn.optimistic && turn.origin !== 'workflow'
      ? [{ icon: 'i-lucide-rotate-ccw', label: 'Retry', onClick: () => emit('retry', turn) }]
      : []),
  ]
  return actions.length ? actions : undefined
})
</script>

<template>
  <KChatTranscript
    v-if="turn.prompt === CLEAR_COMMAND || turn.prompt === COMPACT_COMMAND"
    :turns="[turn]"
  />
  <template v-else>
    <UChatMessage
      :id="`user-${turn.id}`"
      role="user"
      side="right"
      variant="soft"
      :avatar="isWorkflow ? { icon: 'i-lucide-workflow', alt: 'Workflow' } : avatar"
      :parts="[{ type: 'text', text: turn.prompt }]"
      :actions="userActions"
      :ui="{ content: 'space-y-0', container: 'flex-row-reverse justify-start' }"
    >
      <template #content>
        <template v-if="isWorkflow">
          <div
            class="relative"
            :class="isLongWorkflowPrompt && !expanded ? 'max-h-36 overflow-hidden' : ''"
          >
            <ChatComark :markdown="turn.prompt" />
            <div
              v-if="isLongWorkflowPrompt && !expanded"
              class="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-elevated to-transparent"
            />
          </div>
          <button
            v-if="isLongWorkflowPrompt"
            type="button"
            class="mt-1.5 inline-flex items-center gap-1 text-2xs text-muted transition-colors hover:text-highlighted"
            @click="expanded = !expanded"
          >
            <UIcon
              :name="expanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
              class="size-3"
            />
            {{ expanded ? 'Show less' : 'Show full prompt' }}
          </button>
        </template>
        <p
          v-else
          class="whitespace-pre-wrap"
        >
          {{ displayPrompt(turn.prompt) }}
        </p>
        <div class="mt-1.5 flex flex-wrap items-center justify-end gap-1.5 text-3xs text-dimmed">
          <UIcon
            v-if="turn.origin === 'mention'"
            name="i-lucide-at-sign"
            class="size-3"
          />
          <span
            v-if="isWorkflow"
            class="k-mono"
          >workflow step ·</span>
          <span
            v-if="turn.freshContext"
            class="k-mono inline-flex items-center gap-1"
            title="Ran in a conversation of its own; the chat only knows its final message"
          >
            <UIcon
              name="i-lucide-git-fork"
              class="size-3"
            />
            fresh context ·
          </span>
          <span class="k-mono">{{ chatTimestamp(turn.createdAt) }}</span>
          <span
            v-if="waiting"
            class="k-mono"
          >· waits for the current reply</span>
          <template v-if="turn.optimistic && turn.status === 'failed'">
            <span
              class="k-mono"
              style="color: var(--status-error)"
            >· not sent</span>
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-rotate-ccw"
              aria-label="Send again"
              @click="emit('remove', turn); emit('resend', turn)"
            />
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-x"
              aria-label="Dismiss"
              @click="emit('remove', turn)"
            />
          </template>
        </div>
        <div
          v-if="turn.attachments.length"
          class="mt-2 flex flex-wrap justify-end gap-1.5"
        >
          <a
            v-for="a in turn.attachments"
            :key="a.name"
            :href="turn.optimistic ? undefined : `/api/followups/${turn.id}/attachments/${encodeURIComponent(a.name)}`"
            target="_blank"
            class="flex items-center gap-1.5 rounded-md border border-muted px-2 py-1 text-2xs text-muted"
            :class="turn.optimistic ? '' : 'hover:text-highlighted'"
          >
            <img
              v-if="a.type.startsWith('image/') && !turn.optimistic"
              :src="`/api/followups/${turn.id}/attachments/${encodeURIComponent(a.name)}`"
              :alt="a.name"
              class="size-8 rounded object-cover"
            >
            <UIcon
              v-else
              name="i-lucide-file"
              class="size-3.5"
            />
            <span class="k-mono max-w-40 truncate">{{ a.name }}</span>
          </a>
        </div>
      </template>
    </UChatMessage>
    <UChatMessage
      v-if="showsReply"
      :id="`reply-${turn.id}`"
      role="assistant"
      side="left"
      variant="naked"
      :avatar="{ src: '/mascot/knecht-avatar.svg', alt: 'Knecht' }"
      :parts="[{ type: 'text', text: '' }]"
      :actions="assistantActions"
    >
      <template #content>
        <KChatTranscript :turns="[turn, ...continued]" />
      </template>
    </UChatMessage>
  </template>
</template>
