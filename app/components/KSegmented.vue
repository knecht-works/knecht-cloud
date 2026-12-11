<script setup lang="ts" generic="T extends string">
import KInset from '~/components/KInset.vue'
import { UTooltip } from '#components'

const model = defineModel<T>({ required: true })

defineProps<{
  options: readonly { value: T, label: string, description?: string }[]
}>()
</script>

<template>
  <KInset
    flush
    class="flex p-0.5"
  >
    <UTooltip
      v-for="o in options"
      :key="o.value"
      :text="o.description"
      :disabled="!o.description"
    >
      <button
        type="button"
        class="flex-auto cursor-pointer whitespace-nowrap rounded px-2.5 py-1 text-sm transition-colors"
        :class="model === o.value ? 'bg-accented text-highlighted' : 'text-muted hover:text-default'"
        :aria-pressed="model === o.value"
        @click="model = o.value"
      >
        {{ o.label }}
      </button>
    </UTooltip>
  </KInset>
</template>
