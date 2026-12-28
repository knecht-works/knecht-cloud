<script setup lang="ts">
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'

defineProps<{
  label: string
  hint?: string
  preset?: boolean
  fromRepo?: boolean
  danger?: boolean
  /** Shrinks to the height that is left in a flex column, so what it holds scrolls in itself. */
  fit?: boolean
}>()
</script>

<template>
  <div
    class="grid grid-cols-1 gap-2 py-2.5 first:pt-0 last:pb-0 @2xl:grid-cols-[minmax(0,1fr)_var(--setting-control,min(40cqi,24rem))] @2xl:gap-10 @2xl:border-b @2xl:border-muted @2xl:py-3.5 @2xl:last:border-0"
    :class="fit ? 'min-h-80 shrink grid-rows-[auto_minmax(0,1fr)] @2xl:min-h-64 @2xl:grid-rows-[minmax(0,1fr)]' : '@2xl:items-start'"
  >
    <div class="min-w-0">
      <div
        class="flex items-center gap-2 text-sm font-medium"
        :class="danger ? 'text-error' : 'text-highlighted'"
      >
        {{ label }}
        <slot name="mark" />
      </div>
      <p
        v-if="hint || $slots.hint"
        class="mt-0.5 max-w-2xl text-sm text-muted"
      >
        <slot name="hint">
          {{ hint }}
        </slot>
      </p>
    </div>
    <div
      class="min-w-0"
      :class="fit && 'flex min-h-0 flex-col'"
    >
      <slot />
      <p
        v-if="preset"
        class="mt-2 text-sm text-(--status-orange)"
      >
        Preset by the installation.
      </p>
      <p
        v-else-if="fromRepo"
        class="mt-2 text-sm text-(--status-orange)"
      >
        Set in {{ REPO_CONFIG_FILE }}.
      </p>
    </div>
  </div>
</template>
