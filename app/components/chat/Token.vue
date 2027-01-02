<script setup lang="ts">
import type { PromptTokenKind } from '#shared/utils/prompt-tokens'
import { usePromptKnecht } from '~/composables/usePromptKnecht'
import ChatAgentLink from '~/components/chat/AgentLink.vue'
import KKnechtAvatar from '~/components/KKnechtAvatar.vue'
import { UIcon } from '#components'

const props = defineProps<{
  kind: PromptTokenKind
  name: string
  selected?: boolean
  linked?: boolean
}>()

const STYLES: Record<PromptTokenKind, { icon: string, class: string }> = {
  command: { icon: 'i-lucide-square-slash', class: 'bg-(--chart-orange-bg) text-(--chart-orange)' },
  skill: { icon: 'i-lucide-box', class: 'bg-(--chart-purple-bg) text-(--chart-purple)' },
  agent: { icon: 'i-lucide-bot', class: 'bg-(--chart-blue-bg) text-(--chart-blue)' },
  variable: { icon: 'i-lucide-braces', class: 'bg-accented text-default' },
}

const knecht = usePromptKnecht(() => props.kind === 'agent' ? props.name : null)
</script>

<!-- Inline, not flex: a flex chip takes its baseline from the icon and sits off the line. -->
<template>
  <ChatAgentLink
    :name="linked && kind === 'agent' ? name : null"
    class="relative whitespace-nowrap rounded-sm px-1 py-px font-medium"
    :class="[STYLES[kind].class, knecht ? 'ps-[1.8em]' : '', selected ? 'ring-1 ring-current' : '']"
    :title="`${kind} ${name}`"
  >
    <KKnechtAvatar
      v-if="knecht"
      :avatar="knecht.avatar"
      class="absolute inset-y-0 left-0 h-full w-auto rounded-sm"
    />
    <UIcon
      v-else
      :name="STYLES[kind].icon"
      class="mr-1 inline-block size-[1em] align-[-0.15em]"
    />{{ name }}
  </ChatAgentLink>
</template>
