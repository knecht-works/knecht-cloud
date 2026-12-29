<script setup lang="ts">
import { UIcon, UProgress } from '#components'

defineProps<{
  icon: string
  value: string
  detail?: string
  /** A line along the lower edge, for a value that is still on its way. */
  progress?: { label: string, percent: number }
}>()
</script>

<template>
  <!-- Looks like a select with a value, but there is nothing to pick from. -->
  <div
    class="rounded-md bg-elevated ring ring-inset ring-accented"
    :class="[$slots.body && 'flex min-h-0 flex-col', progress && 'relative overflow-hidden']"
  >
    <div
      class="flex h-9 flex-none items-center gap-2.5 ps-2.5"
      :class="$slots.default ? 'pe-1' : 'pe-2.5'"
    >
      <UIcon
        :name="icon"
        class="size-4 flex-none text-dimmed"
      />
      <span
        class="min-w-0 flex-1 truncate text-sm text-highlighted"
        :title="value"
      >{{ value }}</span>
      <span
        v-if="detail"
        class="flex-none text-xs tabular-nums text-muted"
      >{{ detail }}</span>
      <div
        v-if="$slots.default"
        class="flex flex-none items-center"
      >
        <slot />
      </div>
    </div>
    <div
      v-if="$slots.body"
      class="flex min-h-0 flex-1 flex-col gap-2 border-t border-muted px-3 py-2"
    >
      <slot name="body" />
    </div>
    <UProgress
      v-if="progress"
      :model-value="progress.percent || null"
      :aria-label="progress.label"
      size="xs"
      class="absolute inset-x-0 bottom-0"
    />
  </div>
</template>
