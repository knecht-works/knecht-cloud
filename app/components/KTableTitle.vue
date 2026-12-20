<script setup lang="ts">
defineProps<{
  title: string
  description?: string
}>()
</script>

<template>
  <span class="min-w-0">
    <span class="flex min-w-0 items-center gap-2">
      <span class="truncate text-sm font-medium text-highlighted">{{ title }}</span>
      <slot name="meta" />
    </span>
    <span
      v-if="description || $slots.description"
      class="block truncate text-sm text-muted"
    ><slot name="description">{{ description }}</slot></span>
  </span>
</template>
