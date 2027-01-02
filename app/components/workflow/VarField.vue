<script setup lang="ts">
import type { PrismEditor } from 'prism-code-editor'
import { insertText as insertInEditor } from 'prism-code-editor/utils'
import type { StepField, VarGroup } from '~/utils/workflow-steps'
import { computed, ref, nextTick } from 'vue'
import { usePromptPicker } from '~/composables/usePromptPicker'
import { insertText, variableItemsAt, type PickerItem } from '~/utils/prompt-picker'
import KPromptField from '~/components/KPromptField.vue'
import KPromptPickerPopup from '~/components/KPromptPickerPopup.vue'
import WorkflowModelSelect from '~/components/workflow/ModelSelect.vue'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KCodeInput from '~/components/KCodeInput.vue'
import { USwitch, UFormField } from '#components'

const props = defineProps<{
  field: StepField
  groups: VarGroup[]
  disabled?: boolean
  invalid?: boolean
}>()

const model = defineModel<string | boolean>()
const emit = defineEmits<{ focus: [] }>()

const compact = computed(() => !props.field.label)

const wrap = ref<HTMLElement>()

function el(): HTMLInputElement | HTMLTextAreaElement | null {
  return wrap.value?.querySelector('input, textarea') ?? null
}

const flatVars = computed(() => props.groups.flatMap(g => g.vars))
const caret = ref(0)
const text = computed(() => typeof model.value === 'string' ? model.value : '')

const picker = usePromptPicker({
  text: () => text.value,
  items: () => variableItemsAt(text.value, caret.value, flatVars.value),
  pick,
})
const anchor = () => el()?.getBoundingClientRect() ?? null

function openPicker() {
  caret.value = el()?.selectionStart ?? 0
  picker.open.value = !!props.field.vars
}

function close() {
  picker.open.value = false
}

function pick(item: PickerItem) {
  insertAt(insertText(text.value, item), item.start, item.end)
  close()
}

function onKeydown(e: KeyboardEvent) {
  if (!picker.onKeydown(e) && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) close()
}

// Inserts go through the editor's insertText so its undo/redo history stays intact.
const promptField = ref<InstanceType<typeof KPromptField> | null>(null)
const codeEditor = ref<{ editor: PrismEditor | null } | null>(null)

function insertAt(text: string, start: number, end: number) {
  const editor = codeEditor.value?.editor
  if (editor) {
    insertInEditor(editor, text, start, end)
    return
  }
  const input = el()
  const value = String(model.value ?? '')
  model.value = value.slice(0, start) + text + value.slice(end)
  nextTick(() => {
    input?.focus()
    const at = start + text.length
    input?.setSelectionRange(at, at)
  })
}

function insertVar(path: string) {
  if (typeof model.value === 'boolean') return
  if (promptField.value) {
    promptField.value.insert(`{{ ${path} }}`)
    return
  }
  const value = model.value ?? ''
  const cursor = el()?.selectionStart ?? value.length
  insertAt(`{{ ${path} }}`, cursor, cursor)
}

defineExpose({ insertVar, acceptsVars: () => !!props.field.vars })
</script>

<template>
  <USwitch
    v-if="field.input === 'switch'"
    v-model="model as boolean"
    :disabled="disabled"
    :label="field.label"
  />
  <WorkflowModelSelect
    v-else-if="field.input === 'model'"
    v-model="model as string"
    :field="field"
    :disabled="disabled"
  />
  <UFormField
    v-else
    :label="field.label || undefined"
    :required="field.required"
    :help="field.hint"
  >
    <div
      ref="wrap"
      class="relative"
      @focusin="emit('focus')"
    >
      <div
        v-if="field.input === 'code' || field.input === 'prompt'"
        class="w-full overflow-hidden rounded-md ring ring-inset transition-colors focus-within:ring-2 focus-within:ring-primary"
        :class="[
          invalid ? 'ring-(--status-orange)' : disabled ? 'ring-muted' : 'ring-accented',
          disabled ? 'bg-default' : 'bg-elevated',
        ]"
      >
        <KPromptField
          v-if="field.input === 'prompt'"
          ref="promptField"
          :model-value="text"
          :label="field.label"
          :placeholder="field.placeholder ?? ''"
          :disabled="disabled"
          :variables="flatVars"
          content-class="min-h-24 px-2.5 py-2"
          @update:model-value="model = $event"
        />
        <WorkflowCodeEditor
          v-else
          ref="codeEditor"
          v-model="model as string"
          :lang="field.lang ?? 'bash'"
          :placeholder="field.placeholder"
          :disabled="disabled"
          :rows="field.rows"
          @keydown.capture="onKeydown"
          @input="openPicker"
          @click="openPicker"
          @focusout="close"
        />
      </div>
      <KCodeInput
        v-else-if="field.input === 'textarea'"
        v-model="model as string"
        :rows="field.rows ?? 3"
        :disabled="disabled"
        :placeholder="field.placeholder"
        :color="invalid ? 'warning' : undefined"
        :highlight="invalid"
        class="w-full"
        @input="openPicker"
        @click="openPicker"
        @keydown="onKeydown"
        @blur="close"
      />
      <KCodeInput
        v-else
        v-model="model as string"
        :disabled="disabled"
        :placeholder="field.placeholder"
        :size="compact ? 'sm' : undefined"
        :color="invalid ? 'warning' : undefined"
        :highlight="invalid"
        class="w-full"
        @input="openPicker"
        @click="openPicker"
        @keydown="onKeydown"
        @blur="close"
      />

      <KPromptPickerPopup
        v-if="picker.items.value.length"
        v-model:index="picker.index.value"
        :items="picker.items.value"
        :anchor="anchor"
        @pick="pick"
      />
    </div>
  </UFormField>
</template>
