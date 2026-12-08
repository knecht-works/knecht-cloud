<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { NuxtLink, UIcon } from '#components'

defineProps<{
  grid: string
  open: boolean
  to?: RouteLocationRaw
  label?: string
}>()
defineEmits<{ toggle: [] }>()
</script>

<template>
  <div class="border-b border-muted last:border-b-0">
    <!-- With a link the row opens it and only the chevron toggles; cells that hold their own links sit above it on z-1. -->
    <div
      v-if="to"
      class="relative px-4.5 py-3.5 transition-colors hover:bg-elevated"
      :class="grid"
    >
      <NuxtLink
        :to="to"
        :aria-label="label"
        class="absolute inset-0"
      />
      <slot />
      <button
        type="button"
        :aria-expanded="open"
        aria-label="Toggle details"
        class="relative z-1 -m-2 flex cursor-pointer p-2 text-dimmed transition-colors hover:text-highlighted"
        @click="$emit('toggle')"
      >
        <UIcon
          name="i-lucide-chevron-down"
          class="size-4 transition-transform"
          :class="open ? 'rotate-180' : ''"
        />
      </button>
    </div>
    <button
      v-else
      type="button"
      :aria-expanded="open"
      class="group w-full cursor-pointer px-4.5 py-3.5 text-left transition-colors hover:bg-elevated"
      :class="grid"
      @click="$emit('toggle')"
    >
      <slot />
      <UIcon
        name="i-lucide-chevron-down"
        class="size-4 text-dimmed transition-transform group-hover:text-highlighted"
        :class="open ? 'rotate-180' : ''"
      />
    </button>
    <div
      v-if="open"
      class="border-t border-muted bg-base px-2 py-2"
    >
      <slot name="expanded" />
    </div>
  </div>
</template>
