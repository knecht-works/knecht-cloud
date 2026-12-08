<script setup lang="ts">
import { NuxtLink, UIcon } from '#components'

withDefaults(defineProps<{
  icon: string
  title?: string
  tone?: 'error' | 'warning' | 'neutral' | 'success'
  to?: string
}>(), {
  tone: 'error',
})

const TONE = {
  error: 'bg-(--status-error-bg) text-(--status-error)',
  warning: 'bg-(--status-amber-bg) text-(--status-amber)',
  neutral: 'border border-default bg-default text-default',
  success: 'bg-(--primary-bg) text-primary',
}
</script>

<template>
  <div
    class="@container rounded-lg px-4 py-3 text-sm"
    :class="TONE[tone]"
  >
    <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 @md:flex @md:flex-wrap @md:items-center">
      <UIcon
        :name="icon"
        class="mt-px size-4.5 flex-none @md:mt-0"
      />
      <component
        :is="to ? NuxtLink : 'p'"
        :to="to"
        class="min-w-0 @md:flex-[1_1_14rem]"
        :class="to && 'transition-colors hover:text-highlighted'"
      >
        <span class="block max-w-[80ch]">
          <template v-if="title">
            <span class="font-medium">{{ title }}</span><template v-if="$slots.default">
              · <slot />
            </template>
          </template>
          <slot v-else />
        </span>
      </component>
      <div
        v-if="$slots.actions"
        class="col-start-2 flex flex-wrap items-center gap-2 @md:flex-none"
      >
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>
