<script setup lang="ts" generic="T extends string">
import { UTooltip } from '#components'

const model = defineModel<T>({ required: true })

defineProps<{
  options: readonly { value: T, label: string, description?: string }[]
}>()
</script>

<template>
  <div class="flex rounded-md border border-default p-0.5">
    <UTooltip
      v-for="o in options"
      :key="o.value"
      :text="o.description"
      :disabled="!o.description"
    >
      <button
        type="button"
        class="flex-auto cursor-pointer rounded px-2.5 py-1 text-xs transition-colors"
        :class="model === o.value ? 'bg-accented text-highlighted' : 'text-muted hover:text-default'"
        :aria-pressed="model === o.value"
        @click="model = o.value"
      >
        {{ o.label }}
      </button>
    </UTooltip>
  </div>
</template>
