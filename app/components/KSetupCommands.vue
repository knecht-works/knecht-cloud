<script setup lang="ts">
import { computed } from 'vue'
import { fromRepoConfig, type ResolvedEnv } from '#shared/utils/env-spec'
import { devServerError } from '~/utils/dev-server'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KDevServerFields from '~/components/KDevServerFields.vue'
import type { SetupForm } from '~/components/KSetupForm.vue'
import KSetupStep, { type SetupStepState } from '~/components/KSetupStep.vue'

const props = defineProps<{
  resolved: ResolvedEnv
  disabled?: boolean
  suggestedBootCommands: string
  suggestedDevServer: { command: string, port: number } | null
}>()
const form = defineModel<SetupForm>('form', { required: true })

const commandsSuggested = computed(() => !!props.suggestedBootCommands && form.value.bootCommands === props.suggestedBootCommands && !fromRepoConfig(props.resolved.bootCommands))
const serverSuggested = computed(() => {
  const server = props.suggestedDevServer
  return !!server && form.value.devServer === server.command && form.value.previewPort === String(server.port) && !fromRepoConfig(props.resolved.devServer)
})
function stateOf(filled: boolean, suggested: boolean): SetupStepState {
  if (props.disabled) return 'waiting'
  return suggested ? 'suggested' : filled ? 'done' : 'open'
}
const serverError = computed(() => fromRepoConfig(props.resolved.devServer) ? undefined : devServerError(form.value.devServer, form.value.previewPort))
</script>

<template>
  <KSetupStep
    label="Boot commands"
    hint="Knecht reads them from the repository. Change them if you know better."
    :state="stateOf(!!resolved.bootCommands.value.trim(), commandsSuggested)"
    :from-repo="fromRepoConfig(resolved.bootCommands)"
  >
    <div class="k-code-box">
      <WorkflowCodeEditor
        :model-value="fromRepoConfig(resolved.bootCommands) ? resolved.bootCommands.value : form.bootCommands"
        :disabled="disabled || fromRepoConfig(resolved.bootCommands)"
        lang="bash"
        :rows="3"
        :max-height="200"
        placeholder="ddev composer install"
        @update:model-value="form.bootCommands = $event ?? ''"
      />
    </div>
  </KSetupStep>
  <KSetupStep
    label="Dev server"
    hint="Read from the repository as well. Leave it empty if the project needs none."
    :state="stateOf(!!resolved.devServer.value, serverSuggested)"
    :from-repo="fromRepoConfig(resolved.devServer)"
  >
    <KDevServerFields
      v-model:command="form.devServer"
      v-model:port="form.previewPort"
      :resolved="resolved"
      :disabled="disabled"
    />
    <p
      v-if="serverError"
      class="mt-2 text-sm text-(--status-error)"
    >
      {{ serverError }}
    </p>
  </KSetupStep>
</template>
