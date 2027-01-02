<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAgentCatalog } from '~/composables/useAgentCatalog'
import { providePromptKnechte } from '~/composables/usePromptKnecht'
import { usePromptPicker } from '~/composables/usePromptPicker'
import { insertText, promptItemsAt, promptNames, type PickerItem, type PromptCatalog } from '~/utils/prompt-picker'
import type { StepVar } from '~/utils/steps/define'
import ChatPromptEditor from '~/components/chat/PromptEditor.vue'
import KPromptPickerPopup from '~/components/KPromptPickerPopup.vue'

const props = defineProps<{
  label: string
  placeholder?: string
  disabled?: boolean
  variables?: StepVar[]
  // Instructions are never sent as a message, so no command runs from them.
  noCommands?: boolean
  singleLine?: boolean
  autofocus?: boolean
  contentClass?: string
}>()

const model = defineModel<string>({ required: true })
const emit = defineEmits<{ submit: [] }>()

const { data: agents } = useAgentCatalog()
providePromptKnechte(() => agents.value.agents)
const catalog = computed<PromptCatalog>(() => ({
  ...agents.value,
  commands: props.noCommands ? [] : agents.value.commands,
  variables: props.variables,
}))
const names = computed(() => promptNames(catalog.value))

const editor = ref<InstanceType<typeof ChatPromptEditor> | null>(null)
const field = ref<HTMLElement>()
// Where the cursor was last. Before the first focus a click on a variable adds it at the end.
const lastCaret = ref<number | null>(null)
const caret = computed(() => lastCaret.value ?? model.value.length)
const focused = () => !!field.value?.contains(document.activeElement)
const picker = usePromptPicker({
  text: () => model.value,
  items: () => promptItemsAt(model.value, caret.value, catalog.value),
  pick,
})

watch(model, () => {
  picker.open.value = focused()
})

function onCursor(offset: number) {
  if (focused()) lastCaret.value = offset
}

function pick(item: PickerItem) {
  editor.value?.replace(item.start, item.end, insertText(model.value, item))
}

function anchor() {
  const line = editor.value?.caretRect()
  const box = field.value?.getBoundingClientRect()
  if (!line || !box) return null
  const width = Math.min(box.width, 512)
  return { top: line.top, bottom: line.bottom, left: Math.min(line.left, box.right - width), width }
}

defineExpose({
  insert: (text: string) => editor.value?.replace(caret.value, caret.value, text),
})
</script>

<template>
  <div
    ref="field"
    :data-disabled="disabled || undefined"
    :class="disabled ? 'cursor-not-allowed' : ''"
    @keydown.capture="picker.onKeydown"
    @focusout="picker.open.value = false"
  >
    <ChatPromptEditor
      ref="editor"
      v-model="model"
      :multiline="!singleLine"
      :single-line="singleLine"
      :autofocus="autofocus"
      :names="names"
      :label="label"
      :placeholder="placeholder ?? ''"
      :disabled="disabled"
      :content-class="`text-sm ${contentClass ?? ''}`"
      @cursor="onCursor"
      @submit="emit('submit')"
    />
    <KPromptPickerPopup
      v-if="picker.items.value.length"
      v-model:index="picker.index.value"
      :items="picker.items.value"
      :anchor="anchor"
      @pick="pick"
    />
  </div>
</template>
