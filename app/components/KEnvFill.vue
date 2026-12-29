<script setup lang="ts">
import { insertText } from 'prism-code-editor/utils'
import { useTemplateRef } from 'vue'
import { envVarsToText, mergeEnvVars, parseEnvText } from '#shared/utils/env'
import KSpinner from '~/components/KSpinner.vue'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'

const model = defineModel<string>({ required: true })
defineProps<{ disabled?: boolean, loading?: boolean }>()
const code = useTemplateRef('code')

// A whole .env fills the variables that are here instead of listing them twice.
function paste(event: ClipboardEvent) {
  const pasted = parseEnvText(event.clipboardData?.getData('text/plain') ?? '')
  const editor = code.value?.editor
  if (pasted.length < 2 || !editor) return
  event.preventDefault()
  event.stopPropagation()
  const before = parseEnvText(model.value)
  const merged = mergeEnvVars(before, pasted)
  // As after any paste, the caret follows what came in: here the last value that changed. Typed
  // into the editor instead of set from outside, the paste can also be undone.
  const last = merged.findLastIndex((v, i) => v.value !== before[i]?.value)
  const caret = last < 0 ? null : envVarsToText(merged.slice(0, last + 1)).length
  insertText(editor, envVarsToText(merged), 0, editor.value.length, caret)
}
</script>

<template>
  <div
    class="k-code-box relative"
    :aria-busy="loading"
    @paste.capture="paste"
  >
    <!-- As tall as it gets from the start, so nothing below moves when the variables arrive. -->
    <WorkflowCodeEditor
      ref="code"
      v-model="model"
      :disabled="disabled || loading"
      lang="bash"
      :rows="12"
      :max-height="252"
      placeholder="DATABASE_URL=mysql://db/app"
      :class="loading && 'opacity-0!'"
    />
    <div
      v-if="loading"
      class="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted"
    >
      <KSpinner class="size-4" />
      Reading the repository
    </div>
  </div>
</template>
