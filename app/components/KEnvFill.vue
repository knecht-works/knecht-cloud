<script setup lang="ts">
import { envVarsToText, mergeEnvVars, parseEnvText } from '#shared/utils/env'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'

const model = defineModel<string>({ required: true })
defineProps<{ disabled?: boolean }>()

// A whole .env fills the variables that are here instead of listing them twice.
function paste(event: ClipboardEvent) {
  const pasted = parseEnvText(event.clipboardData?.getData('text/plain') ?? '')
  if (pasted.length < 2) return
  event.preventDefault()
  event.stopPropagation()
  model.value = envVarsToText(mergeEnvVars(parseEnvText(model.value), pasted))
}
</script>

<template>
  <div
    class="k-code-box"
    @paste.capture="paste"
  >
    <WorkflowCodeEditor
      v-model="model"
      :disabled="disabled"
      lang="bash"
      :rows="3"
      :max-height="200"
      placeholder="DATABASE_URL=mysql://db/app"
    />
  </div>
</template>
