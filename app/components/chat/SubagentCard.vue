<script setup lang="ts">
import type { ChatItem } from '~/composables/useSessionTranscript'
import { computed, ref } from 'vue'
import ChatToolRow from '~/components/chat/ToolRow.vue'
import KInset from '~/components/KInset.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UIcon } from '#components'

const props = defineProps<{
  item: ChatItem
  children: ChatItem[]
}>()

const open = ref(false)

function inputRecord(item: ChatItem): Record<string, unknown> | null {
  return typeof item.input === 'object' && item.input !== null && !Array.isArray(item.input)
    ? item.input as Record<string, unknown>
    : null
}

const agentName = computed(() => {
  const input = inputRecord(props.item)
  return typeof input?.agent === 'string' && input.agent.trim() ? `@${input.agent.trim()}` : null
})

const running = computed(() =>
  props.item.status === 'pending'
  || props.item.status === 'in_progress'
  || props.children.some(c => c.status === 'pending' || c.status === 'in_progress'),
)

const failed = computed(() =>
  !running.value && (props.item.status === 'failed' || props.children.some(c => c.status === 'failed')),
)

function stripChildPrefix(child: ChatItem): ChatItem {
  const input = inputRecord(child)
  const prefix = typeof input?._parentSubagentTitle === 'string' && input._parentSubagentTitle
    ? `${input._parentSubagentTitle}: `
    : null
  if (!prefix || !child.text.startsWith(prefix)) return child
  return { ...child, text: child.text.slice(prefix.length) }
}

const childRows = computed(() => props.children.map(stripChildPrefix))
const currentChild = computed(() => childRows.value.find(c => c.status === 'pending' || c.status === 'in_progress')?.text ?? null)
const hasDetails = computed(() => childRows.value.length > 0 || Boolean(props.item.output))

const metaSummary = computed(() => {
  if (!childRows.value.length) return null
  const files = new Set(childRows.value.map(c => c.diff?.path).filter(Boolean))
  const calls = `${childRows.value.length} ${childRows.value.length === 1 ? 'tool call' : 'tool calls'}`
  return files.size ? `${calls}, ${files.size} ${files.size === 1 ? 'file' : 'files'} changed` : calls
})
</script>

<template>
  <div class="min-w-0">
    <button
      type="button"
      class="group flex h-6 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left text-xs"
      :class="hasDetails ? 'cursor-pointer hover:bg-hover' : 'cursor-default'"
      @click="hasDetails && (open = !open)"
    >
      <span class="flex size-4 flex-none items-center justify-center">
        <KSpinner
          v-if="running"
          class="size-3.5 text-dimmed"
        />
        <UIcon
          v-else-if="failed"
          name="i-lucide-x"
          class="size-3.5"
          style="color: var(--status-error)"
        />
        <UIcon
          v-else
          name="i-lucide-bot"
          class="size-3.5 text-dimmed"
        />
      </span>
      <span
        v-if="agentName"
        class="flex-none text-dimmed"
      >{{ agentName }}</span>
      <span
        class="min-w-0 truncate"
        :class="running ? 'text-default' : 'text-muted'"
      >{{ item.text }}</span>
      <span
        v-if="!open && currentChild"
        class="min-w-0 flex-1 truncate text-dimmed"
      >· {{ currentChild }}</span>
      <span
        v-else-if="metaSummary"
        class="flex-none text-dimmed"
      >· {{ metaSummary }}</span>
      <UIcon
        v-if="hasDetails"
        name="i-lucide-chevron-down"
        class="ml-auto size-3 flex-none text-dimmed transition-[opacity,transform]"
        :class="[open ? '' : '-rotate-90', open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100']"
      />
    </button>
    <div
      v-if="open"
      class="ml-3 flex flex-col gap-1 border-l border-muted pl-2"
    >
      <ChatToolRow
        v-for="child in childRows"
        :key="child.id"
        :item="child"
      />
      <KInset
        v-if="item.output"
        flush
        class="my-1 overflow-x-auto"
      >
        <pre class="max-h-80 overflow-y-auto whitespace-pre-wrap wrap-break-word px-3 py-2 text-xs leading-relaxed text-muted">{{ item.output }}</pre>
      </KInset>
    </div>
  </div>
</template>
