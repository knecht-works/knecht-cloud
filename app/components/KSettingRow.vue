<script setup lang="ts">
import { REPO_CONFIG_FILE } from '#shared/utils/env-spec'

defineProps<{
  label: string
  hint?: string
  preset?: boolean
  fromRepo?: boolean
  danger?: boolean
}>()
</script>

<template>
  <div class="grid grid-cols-1 gap-2 py-2.5 first:pt-0 last:pb-0 @2xl:grid-cols-[minmax(0,1fr)_min(40cqi,24rem)] @2xl:items-start @2xl:gap-10 @2xl:border-b @2xl:border-muted @2xl:py-3.5 @2xl:last:border-0">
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
    <div class="min-w-0">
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
