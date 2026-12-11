<script setup lang="ts">
import type { PromptTokenKind } from '#shared/utils/prompt-tokens'
import { UIcon } from '#components'

defineProps<{
  kind: PromptTokenKind
  name: string
  selected?: boolean
}>()

const STYLES: Record<PromptTokenKind, { icon: string, class: string }> = {
  command: { icon: 'i-lucide-square-slash', class: 'bg-(--chart-orange-bg) text-(--chart-orange)' },
  skill: { icon: 'i-lucide-box', class: 'bg-(--chart-purple-bg) text-(--chart-purple)' },
  agent: { icon: 'i-lucide-bot', class: 'bg-(--chart-blue-bg) text-(--chart-blue)' },
}
</script>

<!-- Inline, not flex: a flex chip takes its baseline from the icon and sits off the line. -->
<template>
  <span
    class="whitespace-nowrap rounded-sm px-1 py-px font-medium"
    :class="[STYLES[kind].class, selected ? 'ring-1 ring-current' : '']"
    :title="`${kind} ${name}`"
  >
    <UIcon
      :name="STYLES[kind].icon"
      class="mr-1 inline-block size-[1em] align-[-0.15em]"
    />{{ name }}
  </span>
</template>
