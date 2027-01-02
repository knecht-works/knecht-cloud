<script setup lang="ts">
import type { PromptTokenKind } from '#shared/utils/prompt-tokens'
import ChatAgentIcon from '~/components/chat/AgentIcon.vue'
import ChatAgentLink from '~/components/chat/AgentLink.vue'
import { UIcon } from '#components'

defineProps<{
  kind: PromptTokenKind
  name: string
  selected?: boolean
  linked?: boolean
}>()

const STYLES: Record<PromptTokenKind, { icon?: string, class: string }> = {
  command: { icon: 'i-lucide-square-slash', class: 'bg-(--chart-orange-bg) text-(--chart-orange)' },
  skill: { icon: 'i-lucide-box', class: 'bg-(--chart-purple-bg) text-(--chart-purple)' },
  agent: { class: 'bg-(--chart-blue-bg) text-(--chart-blue)' },
  variable: { icon: 'i-lucide-braces', class: 'bg-accented text-default' },
}
</script>

<!-- Inline, not flex: a flex chip takes its baseline from the icon and sits off the line. -->
<template>
  <ChatAgentLink
    :name="linked && kind === 'agent' ? name : null"
    class="whitespace-nowrap rounded-sm px-1 py-px font-medium"
    :class="[STYLES[kind].class, selected ? 'ring-1 ring-current' : '']"
    :title="`${kind} ${name}`"
  >
    <ChatAgentIcon
      v-if="kind === 'agent'"
      :name="name"
      class="mr-1 inline-block size-[1.25em] align-[-0.25em]"
    />
    <UIcon
      v-else
      :name="STYLES[kind].icon"
      class="mr-1 inline-block size-[1em] align-[-0.15em]"
    />{{ name }}
  </ChatAgentLink>
</template>
