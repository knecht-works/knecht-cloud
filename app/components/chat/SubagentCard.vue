<script setup lang="ts">
import type { ChatItem } from '~/composables/useSessionTranscript'
import { computed, ref } from 'vue'
import ChatAgentIcon from '~/components/chat/AgentIcon.vue'
import ChatAgentLink from '~/components/chat/AgentLink.vue'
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
  return typeof input?.agent === 'string' && input.agent.trim() ? input.agent.trim() : null
})

const running = computed(() =>
  props.item.status === 'pending'
  || props.item.status === 'in_progress'
  || props.children.some(c => c.status === 'pending' || c.status === 'in_progress'),
)

const failed = computed(() => !running.value && props.item.status === 'failed')

const childRows = computed(() => props.children)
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
    <div
      class="group relative flex h-6 min-w-0 items-center gap-2 rounded-md px-1 text-sm"
      :class="hasDetails && 'hover:bg-hover'"
    >
      <ChatAgentLink
        :name="agentName"
        class="flex flex-none items-center gap-2 text-dimmed [a]:z-1"
      >
        <ChatAgentIcon
          :name="agentName"
          class="size-5 flex-none"
        />
        <template v-if="agentName">
          @{{ agentName }}
        </template>
      </ChatAgentLink>
      <component
        :is="hasDetails ? 'button' : 'span'"
        :type="hasDetails ? 'button' : undefined"
        :aria-expanded="hasDetails ? open : undefined"
        class="min-w-0 truncate text-left"
        :class="[running ? 'text-default' : 'text-muted', hasDetails && 'cursor-pointer after:absolute after:inset-0']"
        @click="hasDetails && (open = !open)"
      >
        {{ item.text }}
      </component>
      <KSpinner
        v-if="running"
        class="size-3.5 flex-none text-dimmed"
      />
      <UIcon
        v-else-if="failed"
        name="i-lucide-x"
        class="size-3.5 flex-none"
        style="color: var(--status-error)"
      />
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
    </div>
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
