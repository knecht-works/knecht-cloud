<script setup lang="ts">
import { NuxtLink, UIcon } from '#components'

withDefaults(defineProps<{
  icon: string
  title?: string
  tone?: 'error' | 'warning'
  to?: string
}>(), {
  tone: 'error',
})
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-3 text-sm"
    :class="tone === 'warning' ? 'bg-(--status-amber-bg) text-(--status-amber)' : 'bg-(--status-error-bg) text-(--status-error)'"
  >
    <UIcon
      :name="icon"
      class="size-4.5 flex-none"
    />
    <component
      :is="to ? NuxtLink : 'p'"
      :to="to"
      class="min-w-0 flex-[1_1_14rem]"
      :class="to && 'transition-colors hover:text-highlighted'"
    >
      <template v-if="title">
        <span class="font-medium">{{ title }}</span><template v-if="$slots.default">
          · <slot />
        </template>
      </template>
      <slot v-else />
    </component>
    <div
      v-if="$slots.actions"
      class="flex flex-none flex-wrap items-center gap-2"
    >
      <slot name="actions" />
    </div>
  </div>
</template>
