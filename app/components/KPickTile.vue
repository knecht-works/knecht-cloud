<script setup lang="ts">
import { UIcon } from '#components'

defineProps<{
  label: string
  hint?: string
  icon?: string
  stacked?: boolean
  selected?: boolean
  draggable?: boolean
}>()
</script>

<template>
  <button
    type="button"
    :draggable="draggable"
    class="flex items-center rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    :class="[
      stacked ? 'flex-col gap-1.5 p-3.5 text-center' : 'gap-2.5 px-3 py-2.5 text-left',
      selected ? 'border-transparent bg-(--primary-bg) text-primary' : 'border-default bg-elevated text-muted enabled:hover:border-accented enabled:hover:bg-accented',
      draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
    ]"
  >
    <slot name="icon">
      <UIcon
        v-if="icon"
        :name="icon"
        class="size-5 flex-none"
        :class="selected ? '' : 'text-dimmed'"
      />
    </slot>
    <span
      v-if="stacked"
      class="text-xs font-medium"
    >{{ label }}</span>
    <span
      v-else
      class="min-w-0 flex-1"
    >
      <span class="block text-sm font-medium text-default">{{ label }}</span>
      <span
        v-if="hint"
        class="block truncate text-sm text-muted"
      >{{ hint }}</span>
    </span>
    <slot name="trailing" />
  </button>
</template>
