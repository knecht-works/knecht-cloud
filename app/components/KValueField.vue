<script setup lang="ts">
import { UIcon } from '#components'

defineProps<{
  icon: string
  value: string
  detail?: string
}>()
</script>

<template>
  <!-- Looks like a select with a value, but there is nothing to pick from. -->
  <div
    class="rounded-md bg-elevated ring ring-inset ring-accented"
    :class="$slots.body && 'flex min-h-0 flex-1 flex-col'"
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
      class="flex min-h-0 flex-1 flex-col gap-2 border-t border-muted p-3"
    >
      <slot name="body" />
    </div>
  </div>
</template>
