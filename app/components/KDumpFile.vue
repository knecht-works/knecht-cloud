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
    class="flex h-9 items-center gap-2 ps-3 pe-1"
  >
    <UIcon
      name="i-lucide-database"
      class="size-4 flex-none text-dimmed"
    />
    <span class="flex-1 truncate text-sm text-muted">{{ name }}</span>
    <span
      v-if="size"
      class="flex-none text-xs tabular-nums text-dimmed"
    >{{ formatBytes(size) }}</span>
    <slot />
  </KInset>
</template>
