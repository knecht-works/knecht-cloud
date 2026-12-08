<script setup lang="ts">
import KIconButton from '~/components/KIconButton.vue'

const model = defineModel<'grid' | 'list'>({ required: true })

const OPTIONS = [
  { value: 'grid', icon: 'i-lucide-layout-grid', label: 'Card view' },
  { value: 'list', icon: 'i-lucide-rows-3', label: 'List view' },
] as const
</script>

<template>
  <div class="flex gap-2">
    <KIconButton
      v-for="o in OPTIONS"
      :key="o.value"
      :icon="o.icon"
      :label="o.label"
      :aria-pressed="model === o.value"
      :variant="model === o.value ? 'subtle' : 'ghost'"
      @click="model = o.value"
    />
  </div>
</template>
