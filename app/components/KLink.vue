<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { NuxtLink } from '#components'

defineProps<{
  to: RouteLocationRaw
  highlighted?: boolean
}>()
</script>

<template>
  <NuxtLink
    :to="to"
    class="underline underline-offset-2 transition-colors"
    :class="highlighted ? 'text-highlighted' : 'text-default hover:text-highlighted'"
  >
    <slot />
  </NuxtLink>
</template>
