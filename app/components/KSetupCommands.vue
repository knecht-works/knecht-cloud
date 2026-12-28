<script setup lang="ts">
import { computed } from 'vue'
import { fromRepoConfig, type ResolvedEnv } from '#shared/utils/env-spec'
import { devServerError } from '~/utils/dev-server'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KDevServerFields from '~/components/KDevServerFields.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import type { SetupForm } from '~/components/KSetupForm.vue'
import KSetupMark from '~/components/KSetupMark.vue'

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
const serverError = computed(() => fromRepoConfig(props.resolved.devServer) ? undefined : devServerError(form.value.devServer, form.value.previewPort))
</script>

<template>
  <KSettingRow
    label="Boot commands"
    hint="Prepare every new environment. One command per line."
    :from-repo="fromRepoConfig(resolved.bootCommands)"
  >
    <template
      v-if="commandsSuggested"
      #mark
    >
      <KSetupMark />
    </template>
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
  </KSettingRow>
  <KSettingRow
    label="Dev server"
    hint="Command and port. Leave it empty if the project needs none."
    :from-repo="fromRepoConfig(resolved.devServer)"
  >
    <template
      v-if="serverSuggested"
      #mark
    >
      <KSetupMark />
    </template>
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
  </KSettingRow>
</template>
