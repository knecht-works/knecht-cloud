<script setup lang="ts">
import { CLEAR_COMMAND, COMPACT_COMMAND, inlineAttachmentType, turnRetryRefusal } from '#shared/utils/followup'
import { isActiveStatus } from '#shared/utils/run'
import type { ChatItem, ChatTurn } from '~/composables/useSessionTranscript'
import { chatTimestamp, displayPrompt, PROMPT_TOKEN_NAMES } from '~/utils/chat'
import { integrationUi } from '~/utils/integrations'
import { splitPromptTokens } from '#shared/utils/prompt-tokens'
import { computed, inject, ref } from 'vue'
import ChatComark from '~/components/chat/Comark'
import KChatTranscript from '~/components/KChatTranscript.vue'
import KIconButton from '~/components/KIconButton.vue'
import ChatToken from '~/components/chat/Token.vue'
import { UChatAttachment, UChatMessage, UIcon } from '#components'

const props = defineProps<{
  turn: ChatTurn
  continued: ChatTurn[]
  waiting: boolean
  acceptsTurns: boolean
  avatar: { src?: string, alt: string }
  avatarFor?: (login: string | null | undefined) => { src?: string, alt: string }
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

const tokenNames = inject(PROMPT_TOKEN_NAMES, null)
const promptSegments = computed(() => {
  const text = displayPrompt(props.turn.prompt)
  return tokenNames ? splitPromptTokens(text, tokenNames.value) : [{ kind: 'text' as const, text }]
})

const showsReply = computed(() => !props.waiting && !(props.turn.optimistic && props.turn.status === 'failed'))
const activeReply = computed(() => props.continued.at(-1) ?? props.turn)

// sm:pe-11 and sm:end-11: on sm+ the header and actions line up with the bubble instead of the avatar beside it.
const userBubbleUi = { leading: 'hidden sm:inline-flex', leadingAvatar: 'text-xs', header: 'sm:pe-11', actions: 'end-0 sm:end-11 bottom-1', content: 'space-y-0 [&_code]:border-accented [&_pre]:border-accented', container: 'flex-row-reverse justify-start pb-8' }
const assistantBubbleUi = { leading: 'hidden sm:inline-flex', actions: 'bottom-1' }

const promptParts = computed(() => [
  { type: 'text' as const, text: props.turn.prompt },
  ...props.turn.attachments.map(a => ({
    type: 'file' as const,
    mediaType: a.type,
    filename: a.name,
    url: props.turn.optimistic ? '' : `/api/followups/${props.turn.id}/attachments/${encodeURIComponent(a.name)}`,
  })),
])

const failedSend = computed(() => Boolean(props.turn.optimistic && props.turn.status === 'failed'))
const hasUserHeader = computed(() =>
  props.waiting
  || isWorkflow.value
  || props.turn.freshContext
  || props.turn.origin === 'mention'
  || failedSend.value,
)
const userFiles = computed(() => promptParts.value.filter(p => p.type === 'file'))

// Steered messages and back-to-back assistant wake-up messages (e.g. as background subagents finish)
// each start a separate reply block; hoisted child tools stay attached to their subagent card.
const segments = computed(() => {
  const turns = [props.turn, ...props.continued]
  const out: { key: string, steer: ChatItem | null, items: ChatItem[][], lastVisibleType: 'message' | 'other' | null }[] = [
    { key: 'reply', steer: null, items: turns.map(() => []), lastVisibleType: null },
  ]
  const cardSegment = new Map<string, number>()
  turns.forEach((turn, t) => {
    for (const item of turn.items) {
      if (item.type === 'steer') {
        out.push({ key: `steer-${item.id}`, steer: item, items: turns.map(() => []), lastVisibleType: null })
        continue
      }
      const parent = item.parentSubagentId ?? null
      const hoisted = parent !== null && cardSegment.has(parent)
      if (!hoisted && item.type === 'message' && out.at(-1)!.lastVisibleType === 'message') {
        out.push({ key: `msg-${item.id}`, steer: null, items: turns.map(() => []), lastVisibleType: null })
      }
      const segment = hoisted ? cardSegment.get(parent)! : out.length - 1
      const card = item.kind === 'subagent' ? (item.subagentId ?? null) : null
      if (card) cardSegment.set(card, segment)
      out[segment]!.items[t]!.push(item)
      if (!hoisted && item.type !== 'usage') {
        out[segment]!.lastVisibleType = item.type === 'message' ? 'message' : 'other'
      }
    }
  })
  return out.map((segment, i) => {
    const segTurns = turns.map((turn, t) => ({ ...turn, items: segment.items[t]! }))
    const messages = segTurns.flatMap(t => t.items).filter(item => item.type === 'message')
    const text = messages.map(m => m.text).join('\n\n').trim()
    const last = i === out.length - 1
    const turn = activeReply.value
    const actions = [
      ...(text ? [{ icon: 'i-lucide-copy', label: 'Copy reply', onClick: () => emit('copy', text) }] : []),
      ...(last && props.acceptsTurns && !turn.optimistic && !turnRetryRefusal(turn)
        ? [{ icon: 'i-lucide-rotate-ccw', label: 'Retry', onClick: () => emit('retry', turn) }]
        : []),
    ]
    return {
      key: segment.key,
      steer: segment.steer,
      last,
      empty: segment.items.every(items => !items.length),
      turns: segTurns,
      timestamp: messages.at(-1)?.createdAt ?? null,
      actions,
    }
  })
})

function steerAvatar(item: ChatItem): { src?: string, alt: string } {
  const input = typeof item.input === 'object' && item.input !== null && !Array.isArray(item.input)
    ? item.input as { requestedBy?: unknown }
    : null
  const login = typeof input?.requestedBy === 'string' && input.requestedBy ? input.requestedBy : null
  return login && props.avatarFor ? props.avatarFor(login) : props.avatar
}

function hasRunningToolBefore(segmentIndex: number): boolean {
  return segments.value.slice(0, segmentIndex).some(s =>
    s.turns.some(t => t.items.some(i => i.type === 'tool' && (i.status === 'pending' || i.status === 'in_progress'))),
  )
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
    ...(props.acceptsTurns
      ? [
          { icon: 'i-lucide-pencil', label: 'Edit and resend', onClick: () => emit('edit', turn, false) },
          { icon: 'i-lucide-rotate-ccw', label: 'Resend', onClick: () => emit('resend', turn) },
        ]
      : []),
  ]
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
      :parts="promptParts"
      :ui="userBubbleUi"
    >
      <template
        v-if="hasUserHeader"
        #header
      >
        <div class="flex flex-col items-end gap-1.5">
          <div class="flex flex-wrap items-center justify-end gap-1.5 text-xs text-dimmed">
            <span
              v-if="turn.origin === 'mention'"
              class="inline-flex items-center gap-1"
            >
              <UIcon
                name="i-lucide-at-sign"
                class="size-3"
              />
              {{ turn.via ? `${integrationUi(turn.via).label} mention` : 'Mention' }}
            </span>
            <span
              v-if="isWorkflow"
            >Workflow step</span>
            <span
              v-if="turn.freshContext"
              class="inline-flex items-center gap-1"
              title="Ran in a conversation of its own; the chat only knows its final message"
            >
              <UIcon
                name="i-lucide-git-fork"
                class="size-3"
              />
              Fresh context
            </span>
            <span
              v-if="waiting"
              class="inline-flex items-center gap-1"
              title="Waits for the current reply"
            >
              <UIcon
                name="i-lucide-clock"
                class="size-3"
              />
              Queued
            </span>
            <template v-if="failedSend">
              <span style="color: var(--status-error)">{{ turn.error || 'Not sent' }}</span>
              <KIconButton
                v-if="acceptsTurns"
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
            v-if="userFiles.length"
            class="flex flex-wrap items-center justify-end gap-1.5"
          >
            <UChatAttachment
              v-for="part in userFiles"
              :key="part.filename"
              :as="part.url ? 'a' : 'div'"
              :href="part.url || undefined"
              target="_blank"
              :name="part.filename"
              :type="part.mediaType"
              :url="part.url && inlineAttachmentType(part.mediaType) ? part.url : undefined"
              size="sm"
            />
          </div>
        </div>
      </template>
      <template #files="{ parts }">
        <UChatAttachment
          v-for="part in parts"
          :key="part.filename"
          :as="part.url ? 'a' : 'div'"
          :href="part.url || undefined"
          target="_blank"
          :name="part.filename"
          :type="part.mediaType"
          :url="part.url && inlineAttachmentType(part.mediaType) ? part.url : undefined"
          size="sm"
        />
      </template>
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
          <template
            v-for="(segment, i) in promptSegments"
            :key="i"
          >
            <span
              v-if="segment.kind === 'text'"
              v-text="segment.text"
            />
            <ChatToken
              v-else
              :kind="segment.kind"
              :name="segment.name"
            />
          </template>
        </p>
      </template>
      <template
        v-if="userActions?.length"
        #actions
      >
        <span class="me-1 text-xs tabular-nums text-dimmed">{{ chatTimestamp(turn.createdAt) }}</span>
        <KIconButton
          v-for="action in userActions"
          :key="action.label"
          size="xs"
          :icon="action.icon"
          :label="action.label"
          @click="action.onClick"
        />
      </template>
    </UChatMessage>
    <template
      v-for="(segment, i) in showsReply ? segments : []"
      :key="segment.key"
    >
      <UChatMessage
        v-if="segment.steer"
        :id="`steer-${segment.steer.id}`"
        role="user"
        side="right"
        variant="subtle"
        :avatar="steerAvatar(segment.steer)"
        :parts="[{ type: 'text', text: segment.steer.text }]"
        :ui="userBubbleUi"
      >
        <template #header>
          <span
            class="inline-flex items-center gap-1 text-xs text-dimmed"
            title="Sent into the running reply"
          >
            <UIcon
              name="i-lucide-forward"
              class="size-3"
            />
            <span>Steer<template v-if="segment.empty && isActiveStatus(activeReply.status)"> · waiting to be read</template></span>
          </span>
        </template>
        <template #content>
          <p class="whitespace-pre-wrap">
            {{ segment.steer.text }}
          </p>
        </template>
        <template #actions>
          <span
            v-if="segment.steer.createdAt"
            class="me-1 text-xs tabular-nums text-dimmed"
          >{{ chatTimestamp(segment.steer.createdAt) }}</span>
          <KIconButton
            size="xs"
            icon="i-lucide-copy"
            label="Copy"
            @click="emit('copy', segment.steer.text)"
          />
        </template>
      </UChatMessage>
      <UChatMessage
        v-if="!segment.empty || (segment.last && !(segment.steer && hasRunningToolBefore(i)))"
        :id="segment.last ? `reply-${turn.id}` : `reply-${turn.id}-${i}`"
        role="assistant"
        side="left"
        variant="naked"
        :avatar="{ src: '/mascot/knecht-avatar.svg', alt: 'Knecht' }"
        :parts="[{ type: 'text', text: '' }]"
        :ui="assistantBubbleUi"
      >
        <template #content>
          <KChatTranscript
            :turns="segment.turns"
            :partial="!segment.last"
          />
        </template>
        <template
          v-if="segment.actions.length"
          #actions
        >
          <KIconButton
            v-for="action in segment.actions"
            :key="action.label"
            size="xs"
            :icon="action.icon"
            :label="action.label"
            @click="action.onClick"
          />
          <span
            v-if="segment.timestamp"
            class="ms-1 text-xs tabular-nums text-dimmed"
          >{{ chatTimestamp(segment.timestamp) }}</span>
        </template>
      </UChatMessage>
    </template>
  </template>
</template>
