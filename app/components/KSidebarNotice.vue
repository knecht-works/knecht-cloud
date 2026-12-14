<script setup lang="ts">
import { NuxtLink, UIcon, UTooltip } from '#components'

withDefaults(defineProps<{
  icon: string
  label: string
  to: string
  collapsed: boolean
  hint?: string
  tone?: 'primary' | 'warning' | 'error'
}>(), {
  tone: 'primary',
})

const TONE = {
  primary: 'bg-(--primary-bg) text-primary',
  warning: 'bg-(--status-amber-bg) text-(--status-amber)',
  error: 'bg-(--status-error-bg) text-(--status-error)',
}
</script>

<template>
  <UTooltip
    :text="hint ?? label"
    :disabled="!collapsed && !hint"
    :content="{ side: 'right' }"
  >
    <NuxtLink
      :to="to"
      :aria-label="collapsed ? hint ?? label : undefined"
      class="flex items-center rounded-md transition hover:brightness-125"
      :class="[TONE[tone], collapsed ? 'justify-center py-2.5' : 'gap-3 px-3 py-2']"
    >
      <UIcon
        :name="icon"
        :class="collapsed ? 'size-4.5' : 'size-4 flex-none'"
      />
      <span
        v-if="!collapsed"
        class="truncate text-sm font-medium tabular-nums"
      >
        {{ label }}
      </span>
    </NuxtLink>
  </UTooltip>
</template>
