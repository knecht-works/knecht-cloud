<script setup lang="ts">
import { CLEAR_COMMAND, COMPACT_COMMAND } from '#shared/utils/followup'
import type { ChatItem, ChatTurn } from '~/composables/useSessionTranscript'
import { chatTimestamp, displayPrompt, inputString } from '~/utils/chat'
import { computed, ref } from 'vue'
import ChatComark from '~/components/chat/Comark'
import KChatTranscript from '~/components/KChatTranscript.vue'
import KIconButton from '~/components/KIconButton.vue'
import { UChatMessage, UIcon } from '#components'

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

// pe-11: the header lines up with the bubble, not with the avatar beside it.
const userBubbleUi = { header: 'pe-11', content: 'space-y-0 [&_code]:border-accented [&_pre]:border-accented', container: 'flex-row-reverse justify-start' }

// A steered message splits the reply around it. A subagent card keeps the tools it runs after the steer.
const segments = computed(() => {
  const turns = [props.turn, ...props.continued]
  const out: { steer: ChatItem | null, items: ChatItem[][] }[] = [{ steer: null, items: turns.map(() => []) }]
  const cardSegment = new Map<string, number>()
  turns.forEach((turn, t) => {
    for (const item of turn.items) {
      if (item.type === 'steer') {
        out.push({ steer: item, items: turns.map(() => []) })
        continue
      }
      const parent = inputString(item, '_parentSubagentId')
      const segment = parent !== null && cardSegment.has(parent) ? cardSegment.get(parent)! : out.length - 1
      const card = item.kind === 'subagent' ? inputString(item, '_subagentId') : null
      if (card) cardSegment.set(card, segment)
      out[segment]!.items[t]!.push(item)
    }
  })
  return out.map((segment, i) => ({
    steer: segment.steer,
    last: i === out.length - 1,
    empty: segment.items.every(items => !items.length),
    turns: turns.map((turn, t) => ({ ...turn, items: segment.items[t]! })),
  }))
})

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
      variant="subtle"
      :avatar="isWorkflow ? { icon: 'i-lucide-workflow', alt: 'Workflow' } : avatar"
      :parts="[{ type: 'text', text: turn.prompt }]"
      :actions="userActions"
      :ui="userBubbleUi"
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
            class="mt-1.5 inline-flex items-center gap-1 text-xs text-muted transition-colors hover:text-highlighted"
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
        <div class="mt-1.5 flex flex-wrap items-center justify-end gap-1.5 text-xs text-muted">
          <UIcon
            v-if="turn.origin === 'mention'"
            name="i-lucide-at-sign"
            class="size-3"
          />
          <span
            v-if="isWorkflow"
          >workflow step ·</span>
          <span
            v-if="turn.freshContext"
            class="inline-flex items-center gap-1"
            title="Ran in a conversation of its own; the chat only knows its final message"
          >
            <UIcon
              name="i-lucide-git-fork"
              class="size-3"
            />
            fresh context ·
          </span>
          <span class="tabular-nums">{{ chatTimestamp(turn.createdAt) }}</span>
          <span
            v-if="waiting"
          >· waits for the current reply</span>
          <template v-if="turn.optimistic && turn.status === 'failed'">
            <span
              style="color: var(--status-error)"
            >· not sent</span>
            <KIconButton
              size="xs"
              icon="i-lucide-rotate-ccw"
              label="Send again"
              @click="emit('remove', turn); emit('resend', turn)"
            />
            <KIconButton
              size="xs"
              icon="i-lucide-x"
              label="Dismiss"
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
            class="flex items-center gap-1.5 rounded-md border border-muted px-2 py-1 text-xs text-muted"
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
            <span class="max-w-40 truncate">{{ a.name }}</span>
          </a>
        </div>
      </template>
    </UChatMessage>
    <template
      v-for="(segment, i) in showsReply ? segments : []"
      :key="segment.steer?.id ?? 'reply'"
    >
      <UChatMessage
        v-if="segment.steer"
        :id="`steer-${segment.steer.id}`"
        role="user"
        side="right"
        variant="subtle"
        :avatar="avatar"
        :parts="[{ type: 'text', text: segment.steer.text }]"
        :ui="userBubbleUi"
      >
        <template #header>
          <span
            class="inline-flex items-center gap-1 text-xs text-muted"
            title="Sent into the running reply"
          >
            <UIcon
              name="i-lucide-forward"
              class="size-3"
            />
            Steer
          </span>
        </template>
        <template #content>
          <p class="whitespace-pre-wrap">
            {{ segment.steer.text }}
          </p>
        </template>
      </UChatMessage>
      <UChatMessage
        v-if="segment.last || !segment.empty"
        :id="segment.last ? `reply-${turn.id}` : `reply-${turn.id}-${i}`"
        role="assistant"
        side="left"
        variant="naked"
        :avatar="{ src: '/mascot/knecht-avatar.svg', alt: 'Knecht' }"
        :parts="[{ type: 'text', text: '' }]"
        :actions="segment.last ? assistantActions : undefined"
      >
        <template #content>
          <KChatTranscript
            :turns="segment.turns"
            :partial="!segment.last"
          />
        </template>
      </UChatMessage>
    </template>
  </template>
</template>
