<script setup lang="ts">
import { NuxtLink, UIcon } from '#components'

defineProps<{ icon: string, iconColor?: string, title: string, to?: string }>()
</script>

<template>
  <div class="k-card flex flex-wrap items-center gap-x-4 gap-y-3 border-(--status-error)/60 px-5 py-4">
    <UIcon
      :name="icon"
      class="size-5 flex-none"
      :style="{ color: iconColor ?? 'var(--status-error)' }"
    />
    <component
      :is="to ? NuxtLink : 'div'"
      :to="to"
      class="group min-w-0 flex-1"
    >
      <p class="text-sm font-medium text-highlighted">
        {{ title }}
      </p>
      <p
        v-if="$slots.default"
        class="text-xs text-dimmed"
        :class="to && 'transition-colors group-hover:text-muted'"
      >
        <slot />
      </p>
    </component>
    <div
      v-if="$slots.actions"
      class="flex flex-none flex-wrap items-center gap-2"
    >
      <slot name="actions" />
    </div>
  </div>
</template>
