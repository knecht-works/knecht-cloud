<script setup lang="ts">
import { computed } from 'vue'
import { fromRepoConfig, type DetectedEnv, type ResolvedEnv, type StackOverrides } from '#shared/utils/env-spec'
import { devServerError } from '~/utils/dev-server'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KDevServerFields from '~/components/KDevServerFields.vue'
import type { SetupForm } from '~/components/KSetupForm.vue'
import KSetupStep, { type SetupStepState } from '~/components/KSetupStep.vue'
import KStackFields from '~/components/KStackFields.vue'

const props = defineProps<{
  // What Knecht read from the repo; null until then.
  detected: DetectedEnv | null
  resolved: ResolvedEnv
  disabled?: boolean
  suggestedBootCommands: string
  suggestedDevServer: { command: string, port: number } | null
}>()
const form = defineModel<SetupForm>('form', { required: true })

const stack = computed({
  get: (): StackOverrides => {
    const { phpVersion, nodeVersion, packageManager, database } = form.value
    return { phpVersion, nodeVersion, packageManager, database }
  },
  set: (versions) => {
    form.value = { ...form.value, ...versions }
  },
})
const stackLocked = computed(() =>
  [props.resolved.phpVersion, props.resolved.nodeVersion, props.resolved.packageManager, props.resolved.database].some(fromRepoConfig))
const stackState = computed((): SetupStepState => Object.values(stack.value).some(Boolean) || stackLocked.value ? 'done' : 'suggested')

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
    v-if="detected?.source === 'generated'"
    label="Environment"
    hint="Detected from the repository."
    :state="stackState"
    :from-repo="stackLocked"
  >
    <KStackFields
      v-model="stack"
      :detected="detected"
      :resolved="resolved"
    />
  </KSetupStep>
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
