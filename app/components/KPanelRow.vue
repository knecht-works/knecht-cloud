<script setup lang="ts">
import { NuxtLink } from '#components'

defineProps<{
  to?: string
  target?: string
}>()
</script>

<template>
  <component
    :is="to ? NuxtLink : 'div'"
    :to="to"
    :target="target"
    class="flex items-center gap-3 border-b border-muted py-3 transition-colors last:border-b-0 hover:bg-elevated"
  >
    <slot />
  </component>
</template>
