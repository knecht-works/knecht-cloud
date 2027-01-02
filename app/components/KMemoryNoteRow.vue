<script setup lang="ts">
import KIconButton from '~/components/KIconButton.vue'
import KPanelRow from '~/components/KPanelRow.vue'
import KPromptField from '~/components/KPromptField.vue'
import KSaveStatus from '~/components/KSaveStatus.vue'

defineProps<{
  label: string
  placeholder?: string
  autofocus?: boolean
  error?: string
}>()
const model = defineModel<string>({ required: true })
const emit = defineEmits<{ enter: [], blur: [], delete: [] }>()
</script>

<template>
  <KPanelRow class="group px-5 focus-within:bg-elevated">
    <div class="flex min-w-0 flex-1 flex-col gap-1">
      <KPromptField
        v-model="model"
        :label="label"
        :placeholder="placeholder"
        :autofocus="autofocus"
        no-commands
        single-line
        @submit="emit('enter')"
        @focusout="emit('blur')"
      />
      <KSaveStatus
        v-if="error"
        state="error"
        :error-text="error"
      />
      <slot />
    </div>
    <KIconButton
      icon="i-lucide-trash-2"
      label="Delete note"
      size="sm"
      class="-my-1.5 -me-3.5 self-start transition-opacity focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100 pointer-fine:opacity-0"
      @mousedown.prevent
      @click="emit('delete')"
    />
  </KPanelRow>
</template>
