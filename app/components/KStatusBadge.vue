<script setup lang="ts">
import type { RunStatusMeta } from '~/utils/dashboard'

type Tone = RunStatusMeta['dot']

defineProps<{
  meta?: RunStatusMeta
  tone?: Tone
  label?: string
  size?: 'md'
}>()

const TONE: Record<Tone, string> = {
  primary: 'bg-(--primary-bg) text-primary',
  orange: 'bg-(--status-orange-bg) text-(--status-orange)',
  amber: 'bg-(--status-amber-bg) text-(--status-amber)',
  error: 'bg-(--status-error-bg) text-(--status-error)',
  neutral: 'bg-elevated text-muted',
}
</script>

<template>
  <span
    class="flex flex-none items-center rounded-md text-xs font-medium"
    :class="[size === 'md' ? 'px-2.5 py-1' : 'px-2 py-0.5', TONE[tone ?? meta?.dot ?? 'neutral']]"
  >
    {{ label ?? meta?.label }}
  </span>
</template>
