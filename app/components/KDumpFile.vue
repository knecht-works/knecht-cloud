<script setup lang="ts">
import { formatBytes } from '#shared/utils/bytes'
import KInset from '~/components/KInset.vue'
import { UIcon } from '#components'

defineProps<{
  name: string
  size?: number | null
}>()
</script>

<template>
  <KInset
    flush
    :class="$slots.body && 'flex min-h-0 flex-1 flex-col'"
  >
    <div class="flex h-9 flex-none items-center gap-2 ps-3 pe-1">
      <UIcon
        name="i-lucide-database"
        class="size-4 flex-none text-primary"
      />
      <span class="flex-1 truncate text-sm text-muted">{{ name }}</span>
      <span
        v-if="size"
        class="flex-none text-xs tabular-nums text-dimmed"
      >{{ formatBytes(size) }}</span>
      <slot />
    </div>
    <div
      v-if="$slots.body"
      class="flex min-h-0 flex-1 flex-col gap-2 border-t border-muted p-3"
    >
      <slot name="body" />
    </div>
  </KInset>
</template>
