<script setup lang="ts">
import type { RunStatusMeta } from '~/utils/dashboard'

defineProps<{
  meta: RunStatusMeta
  size?: 'md'
}>()

const BADGE_BG: Record<RunStatusMeta['dot'], string> = {
  primary: 'var(--primary-bg)',
  orange: 'var(--status-orange-bg)',
  amber: 'var(--status-amber-bg)',
  error: 'var(--status-error-bg)',
  neutral: 'var(--ui-bg-elevated)',
}
</script>

<template>
  <span
    class="flex flex-none items-center rounded-md text-xs font-medium"
    :class="size === 'md' ? 'px-2.5 py-1' : 'px-2 py-0.5'"
    :style="{
      color: meta.dot === 'neutral' ? 'var(--text-muted)' : meta.text,
      background: BADGE_BG[meta.dot],
    }"
  >
    {{ meta.label }}
  </span>
</template>
