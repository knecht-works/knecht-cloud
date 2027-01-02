<script setup lang="ts">
import KModal from '~/components/KModal.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })

defineProps<{
  title: string
  description: string
  detail: string
  confirmLabel?: string
  loading?: boolean
}>()

const emit = defineEmits<{ confirm: [] }>()
</script>

<template>
  <KModal
    v-model:open="open"
    :title="title"
    :description="description"
  >
    <slot />
    <p class="text-sm text-muted">
      {{ detail }}
    </p>
    <template #footer>
      <UButton
        size="lg"
        color="error"
        :label="confirmLabel ?? 'Delete'"
        :loading="loading"
        @click="emit('confirm')"
      />
    </template>
  </KModal>
</template>
