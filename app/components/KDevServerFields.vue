<script setup lang="ts">
import type { ResolvedEnv } from '#shared/utils/env-spec'
import { fromRepoConfig } from '#shared/utils/env-spec'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import { UInput } from '#components'

defineProps<{ resolved: ResolvedEnv, disabled?: boolean }>()
const command = defineModel<string>('command', { required: true })
const port = defineModel<string>('port', { required: true })
</script>

<template>
  <div class="grid grid-cols-[1fr_5.5rem] items-start gap-2">
    <div class="k-code-box">
      <WorkflowCodeEditor
        :model-value="fromRepoConfig(resolved.devServer) ? resolved.devServer.value ?? '' : command"
        :disabled="disabled || fromRepoConfig(resolved.devServer)"
        lang="bash"
        :rows="1"
        placeholder="npm run dev"
        @update:model-value="command = $event ?? ''"
      />
    </div>
    <UInput
      :model-value="fromRepoConfig(resolved.previewPort) ? String(resolved.previewPort.value) : port"
      :disabled="disabled || fromRepoConfig(resolved.previewPort)"
      placeholder="Port"
      aria-label="Port"
      inputmode="numeric"
      @update:model-value="port = String($event)"
    />
  </div>
</template>
