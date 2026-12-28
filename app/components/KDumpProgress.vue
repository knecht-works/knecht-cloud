<script setup lang="ts">
import type { DumpProgress } from '~/composables/useProjectDump'
import KIconButton from '~/components/KIconButton.vue'
import { UProgress } from '#components'

defineProps<{
  progress: DumpProgress
  uploading?: boolean
  compact?: boolean
}>()
const emit = defineEmits<{ cancel: [] }>()
</script>

<template>
  <div
    v-if="compact"
    class="w-full"
  >
    <p class="text-sm text-muted">
      {{ progress.label }}
    </p>
    <UProgress
      :model-value="progress.percent || null"
      :aria-label="progress.label"
      size="xs"
      class="mt-2"
    />
  </div>
  <div
    v-else
    class="w-full"
  >
    <div class="flex h-6 items-center gap-2">
      <span
        v-if="progress.step"
        class="text-sm font-medium text-default"
      >{{ progress.step }}</span>
      <span class="flex-1 text-left text-sm font-medium text-default">{{ progress.label }}</span>
      <KIconButton
        size="xs"
        icon="i-lucide-x"
        :label="uploading ? 'Cancel upload' : 'Cancel import'"
        @click="emit('cancel')"
      />
    </div>
    <UProgress
      :model-value="progress.percent || null"
      :aria-label="progress.label"
      size="xs"
      class="mt-2"
    />
    <p class="mt-2 text-left text-xs leading-4 text-muted">
      {{ progress.detail }}
    </p>
  </div>
</template>
