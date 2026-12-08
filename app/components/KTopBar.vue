<script setup lang="ts">
withDefaults(defineProps<{
  title: string
  sub?: string
  eyebrow?: string
}>(), {})
</script>

<template>
  <div class="mb-4.5 flex min-h-10 flex-wrap items-center justify-between gap-x-6 gap-y-3">
    <div class="min-w-0">
      <div
        v-if="eyebrow"
        class="k-label mb-2 text-muted"
      >
        {{ eyebrow }}
      </div>
      <h1 class="text-2xl font-semibold leading-tight tracking-tight text-highlighted">
        {{ title }}
      </h1>
      <p
        v-if="sub"
        class="mt-1.5 max-w-140 text-sm text-muted"
      >
        {{ sub }}
      </p>
    </div>
    <div
      v-if="$slots.actions"
      class="flex flex-none flex-wrap items-center gap-3"
    >
      <slot name="actions" />
    </div>
  </div>
</template>
