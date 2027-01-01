<script setup lang="ts">
import { createEditor, type PrismEditor } from 'prism-code-editor'
import { defaultKeymap, editHistory, editorCommands } from 'prism-code-editor/commands'
import { matchBrackets } from 'prism-code-editor/match-brackets'
import 'prism-code-editor/prism/languages/bash'
import 'prism-code-editor/prism/languages/javascript'
import 'prism-code-editor/prism/languages/markdown'
import 'prism-code-editor/prism/languages/yaml'
import 'prism-code-editor/languages/bash'
import 'prism-code-editor/languages/clike'
import 'prism-code-editor/layout.css'
import 'prism-code-editor/themes/github-dark.css'
import { useFormField } from '#imports'
import { ref, shallowRef, onMounted, watch, onBeforeUnmount } from 'vue'

const props = defineProps<{
  lang: 'javascript' | 'bash' | 'markdown'
  placeholder?: string
  disabled?: boolean
  rows?: number
  maxHeight?: number
  ariaLabel?: string
}>()

const model = defineModel<string>({ default: '' })

const { id } = useFormField()

const host = ref<HTMLElement>()
const editor = shallowRef<PrismEditor | null>(null)

onMounted(() => {
  editor.value = createEditor(host.value!, {
    language: props.lang,
    value: model.value ?? '',
    wordWrap: true,
    lineNumbers: false,
    readOnly: props.disabled,
    tabSize: 2,
    onUpdate: value => model.value = value,
  }, editorCommands(defaultKeymap), editHistory(), matchBrackets(true))
  if (id.value) editor.value.textarea.id = id.value
  if (props.ariaLabel) editor.value.textarea.ariaLabel = props.ariaLabel
})

watch(model, (value) => {
  const ed = editor.value
  if (ed && ed.value !== (value ?? '')) ed.setOptions({ value: value ?? '' })
})
watch(() => props.disabled, readOnly => editor.value?.setOptions({ readOnly }))

onBeforeUnmount(() => editor.value?.remove())

defineExpose({ editor })
</script>

<template>
  <div
    class="k-code-editor relative"
    :data-disabled="disabled || undefined"
    :class="disabled ? 'cursor-not-allowed opacity-75 [&_textarea]:cursor-not-allowed [&_textarea]:caret-transparent!' : ''"
    :style="{ '--code-min-lines': rows ?? 3, '--code-max-height': maxHeight ? `${maxHeight}px` : 'none' }"
  >
    <div ref="host" />
    <!-- The editor only exists after mount; this keeps its size until then. -->
    <pre
      v-if="!editor"
      class="k-code-fallback"
    >{{ model }}</pre>
    <span
      v-if="props.placeholder && !model"
      aria-hidden="true"
      class="k-mono pointer-events-none absolute left-2.5 top-(--code-pad) whitespace-pre-wrap text-sm text-dimmed"
    >{{ props.placeholder }}</span>
  </div>
</template>

<style scoped>
.k-code-editor {
  /* One line is as tall as a md input. */
  --code-pad: calc((2.25rem - 1.4 * 14px) / 2);
}
.k-code-editor :deep(.prism-code-editor) {
  font-family: var(--font-mono);
  font-size: 14px;
  min-height: calc(var(--code-min-lines) * 1.4em + 2 * var(--code-pad));
  max-height: var(--code-max-height);
  resize: vertical;
  --pce-bg: transparent;
  --pce-cursor: var(--text-default);
  --pce-selection: var(--primary-bg);
  --padding-inline: 0.625rem;
  --pce-bg-highlight: transparent;
  --pce-border-highlight: none;
}
.k-code-editor :deep(.pce-wrapper) {
  margin: var(--code-pad) 0;
}
.k-code-fallback {
  font-family: var(--font-mono);
  font-size: 14px;
  line-height: 1.4;
  min-height: calc(var(--code-min-lines) * 1.4em + 2 * var(--code-pad));
  max-height: var(--code-max-height);
  overflow: hidden;
  padding: var(--code-pad) 0.625rem;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--text-default);
}
</style>
