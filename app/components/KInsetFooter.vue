<script setup lang="ts">
import { UIcon } from '#components'

defineProps<{ icon: string }>()
</script>

<template>
  <p class="flex items-center gap-1.5 border-t border-muted px-3.5 py-2 text-xs text-muted">
    <UIcon
      :name="icon"
      class="size-3.5 flex-none"
    />
    <slot />
  </p>
</template>
