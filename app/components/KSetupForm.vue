<script setup lang="ts" generic="T extends DumpProject">
import { computed, useTemplateRef, watch } from 'vue'
import { parseEnvText } from '#shared/utils/env'
import { fromRepoConfig, type DetectedEnv, type ResolvedEnv, type StackOverrides, type UrlMode } from '#shared/utils/env-spec'
import type { DumpProject } from '~/composables/useProjectDump'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KDumpRemove from '~/components/KDumpRemove.vue'
import KEnvFill from '~/components/KEnvFill.vue'
import KSetupCommands from '~/components/KSetupCommands.vue'
import KSetupStep, { type SetupStepState } from '~/components/KSetupStep.vue'
import KStackFields from '~/components/KStackFields.vue'
import { USelectMenu } from '#components'

export interface SetupRepo {
  label: string
  disabled?: boolean
}

export interface SetupForm extends StackOverrides {
  envText: string
  bootCommands: string
  devServer: string
  previewPort: string
  // One folder per line.
  sharedFolders: string
  urlMode: UrlMode
}

const props = defineProps<{
  repos: SetupRepo[]
  loadingRepos: boolean
  // The project exists already, so its repo is settled.
  repoLocked: boolean
  branches: string[]
  loadingBranches: boolean
  // What Knecht read from the repo; null until then.
  detected: DetectedEnv | null
  resolved: ResolvedEnv
  reading: boolean
  unreadable: boolean
  active: boolean
  pendingDump: File | null
  suggestedEnvText: string
  suggestedBootCommands: string
  suggestedDevServer: { command: string, port: number } | null
}>()
const repo = defineModel<SetupRepo | undefined>('repo', { required: true })
const branch = defineModel<string | undefined>('branch', { required: true })
const form = defineModel<SetupForm>('form', { required: true })
const project = defineModel<T | null>('project', { required: true })
const emit = defineEmits<{ pickDump: [file: File], clearDump: [] }>()

// Until the repo is read, nobody can tell what the project takes.
const known = computed(() => !!repo.value && !!props.detected)

const stack = computed({
  get: (): StackOverrides => {
    const { phpVersion, nodeVersion, packageManager, database } = form.value
    return { phpVersion, nodeVersion, packageManager, database }
  },
  set: (versions) => {
    form.value = { ...form.value, ...versions }
  },
})
const stackLocked = (resolved: ResolvedEnv) =>
  [resolved.phpVersion, resolved.nodeVersion, resolved.packageManager, resolved.database].some(fromRepoConfig)

const envVars = computed(() => parseEnvText(form.value.envText))
const emptyVars = computed(() => envVars.value.filter(v => !v.value).length)
const envState = computed((): SetupStepState => {
  if (!known.value) return 'waiting'
  if (!envVars.value.length) return 'open'
  if (emptyVars.value) return 'missing'
  return form.value.envText === props.suggestedEnvText ? 'suggested' : 'done'
})
const stackState = computed((): SetupStepState => Object.values(stack.value).some(Boolean) || stackLocked(props.resolved) ? 'done' : 'suggested')

const dumpFlow = useTemplateRef('dumpFlow')
const dumpBox = useTemplateRef('dumpBox')
// Its tables open below the fold, right where the user just clicked.
let justPicked = false
watch(() => [dumpFlow.value?.hasDump, dumpFlow.value?.canEmpty], ([, canEmpty]) => {
  if (justPicked) dumpBox.value?.scrollIntoView({ block: 'nearest' })
  if (canEmpty) justPicked = false
}, { flush: 'post' })
function pickDump(file: File) {
  justPicked = true
  emit('pickDump', file)
}
defineExpose({
  dumpSummary: computed(() => dumpFlow.value?.canEmpty && dumpFlow.value.selected.length ? dumpFlow.value.summary : null),
  // Empties the chosen tables, or imports the dump as it is. False when that did not start.
  applyDump: async () => {
    const flow = dumpFlow.value
    return !flow || !(flow.importing || (flow.canEmpty && flow.selected.length)) || await flow.run()
  },
})
</script>

<template>
  <div class="flex h-[100cqh] flex-col [--step-control:calc(50%+0.375rem)]">
    <KSetupStep
      label="Repository"
      hint="The code Knecht works on. Pull requests target the selected branch."
      :state="repo ? 'done' : 'missing'"
    >
      <div class="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <USelectMenu
          v-model="repo"
          :items="repos"
          :loading="loadingRepos || reading"
          :disabled="repoLocked"
          placeholder="Select a repo"
          aria-label="Repository"
          icon="i-simple-icons-github"
          class="w-full"
        />
        <USelectMenu
          v-model="branch"
          :items="branches"
          :loading="loadingBranches"
          :disabled="!repo"
          placeholder="Branch"
          aria-label="Branch"
          icon="i-lucide-git-branch"
          class="w-full"
        />
      </div>
      <KAlertBanner
        v-if="unreadable && !reading"
        tone="warning"
        icon="i-lucide-triangle-alert"
        class="mt-2"
      >
        Knecht could not read this repository, so nothing is filled in.
      </KAlertBanner>
    </KSetupStep>
    <KSetupStep
      v-if="detected?.source === 'generated'"
      label="Environment"
      hint="Detected from the repository."
      :state="stackState"
      :from-repo="stackLocked(resolved)"
    >
      <KStackFields
        v-model="stack"
        :detected="detected"
        :resolved="resolved"
      />
    </KSetupStep>
    <KSetupStep
      label="Env variables"
      hint="Paste your local .env to fill all values at once."
      :state="envState"
    >
      <template
        v-if="known && emptyVars"
        #note
      >
        <p class="mt-1.5 text-sm tabular-nums text-(--status-amber)">
          {{ emptyVars }} of {{ envVars.length }} {{ envVars.length === 1 ? 'value is' : 'values are' }} empty.
        </p>
      </template>
      <KEnvFill
        v-model="form.envText"
        :disabled="!known"
      />
    </KSetupStep>
    <KSetupStep
      v-if="known && resolved.hasDb.value"
      label="Database dump"
      hint="Optional. A .sql, .sql.gz or .zip file."
      :state="dumpFlow?.hasDump ? 'done' : 'open'"
      :fit="dumpFlow?.canEmpty"
    >
      <div
        ref="dumpBox"
        class="flex min-h-0 scroll-mb-4 flex-col"
      >
        <KDumpFlow
          ref="dumpFlow"
          v-model:project="project"
          :active="active"
          :pending="pendingDump"
          @pick="pickDump"
          @clear="emit('clearDump')"
        >
          <template #actions>
            <KDumpRemove v-model:project="project" />
          </template>
        </KDumpFlow>
      </div>
    </KSetupStep>
    <KSetupCommands
      v-model:form="form"
      :resolved="resolved"
      :disabled="!known"
      :suggested-boot-commands="suggestedBootCommands"
      :suggested-dev-server="suggestedDevServer"
    />
  </div>
</template>
