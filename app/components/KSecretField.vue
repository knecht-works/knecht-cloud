<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import KIconButton from '~/components/KIconButton.vue'
import { UInput } from '#components'

const model = defineModel<string>({ required: true })

const props = defineProps<{
  preview?: string | null
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
}>()

const focused = ref(false)
const masked = computed(() => !!props.preview && !focused.value && !model.value)
// A text field that hides what is typed: a browser offers to save a password field, and this is none.
const revealed = ref(false)
watch(model, (value) => {
  if (!value) revealed.value = false
})
</script>

<template>
  <div class="flex items-center gap-2">
    <UInput
      :model-value="masked ? preview! : model"
      type="text"
      :readonly="masked"
      :placeholder="preview ? 'Enter a new value to replace it' : placeholder"
      :disabled="disabled"
      :trailing-icon="preview ? 'i-lucide-lock' : undefined"
      :ui="{ base: masked || revealed ? undefined : '[-webkit-text-security:disc]', trailingIcon: 'size-3.5 text-dimmed', trailing: model ? 'pe-1' : undefined }"
      autocomplete="off"
      spellcheck="false"
      :color="invalid ? 'error' : undefined"
      :highlight="invalid"
      class="min-w-0 flex-1"
      @update:model-value="(value: string | number) => { if (!masked) model = String(value) }"
      @focus="() => { focused = true }"
      @blur="() => { focused = false }"
    >
      <template
        v-if="model"
        #trailing
      >
        <KIconButton
          :icon="revealed ? 'i-lucide-eye-off' : 'i-lucide-eye'"
          :label="revealed ? 'Hide value' : 'Show value'"
          :aria-pressed="revealed"
          :disabled="disabled"
          @click="revealed = !revealed"
        />
      </template>
    </UInput>
    <slot />
  </div>
</template>
