<script setup lang="ts" generic="T extends DumpProject">
import { computed, useTemplateRef, watch } from 'vue'
import { fromRepoConfig, type DetectedEnv, type ResolvedEnv, type StackOverrides } from '#shared/utils/env-spec'
import type { DumpProject } from '~/composables/useProjectDump'
import { withDatabase, withPastedEnv, type RepoSetup, type SetupForm } from '~/utils/setup-form'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KEnvFill from '~/components/KEnvFill.vue'
import KSettingRow from '~/components/KSettingRow.vue'
import KSpinner from '~/components/KSpinner.vue'
import KStackFields from '~/components/KStackFields.vue'
import { USelectMenu } from '#components'

export interface SetupRepo {
  label: string
  disabled?: boolean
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
  repoSetup: RepoSetup
  reading: boolean
  unreadable: boolean
  active: boolean
  pendingDump: File | null
}>()
const repo = defineModel<SetupRepo | undefined>('repo', { required: true })
const branch = defineModel<string | undefined>('branch', { required: true })
const form = defineModel<SetupForm>('form', { required: true })
const project = defineModel<T | null>('project', { required: true })
const emit = defineEmits<{ pickDump: [file: File], clearDump: [] }>()

const stack = computed({
  get: (): StackOverrides => {
    const { phpVersion, nodeVersion, packageManager, database } = form.value
    return { phpVersion, nodeVersion, packageManager, database }
  },
  set: ({ database, ...versions }) => {
    const next = { ...form.value, ...versions }
    form.value = database === next.database ? next : withDatabase(next, props.repoSetup, database)
  },
})
const stackLocked = (resolved: ResolvedEnv) =>
  [resolved.phpVersion, resolved.nodeVersion, resolved.packageManager, resolved.database].some(fromRepoConfig)

const dumpFlow = useTemplateRef('dumpFlow')
const dumpBox = useTemplateRef('dumpBox')
// Its tables open below the fold, right where the user just clicked.
watch(() => [dumpFlow.value?.hasDump, dumpFlow.value?.canEmpty], () => dumpBox.value?.scrollIntoView({ block: 'nearest' }), { flush: 'post' })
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
  <div class="flex min-h-full flex-col">
    <KSettingRow
      label="Repository"
      :hint="!detected || unreadable ? undefined : detected.source === 'ddev' ? 'Boots from its .ddev/config.yaml.' : 'No ddev config. Knecht generates one.'"
    >
      <USelectMenu
        v-model="repo"
        :items="repos"
        :loading="loadingRepos"
        :disabled="repoLocked"
        placeholder="Select a repo"
        aria-label="Repository"
        icon="i-simple-icons-github"
        class="w-full"
      />
    </KSettingRow>
    <KSettingRow
      label="Branch"
      hint="Pull requests target this branch."
    >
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
    </KSettingRow>
    <div
      v-if="reading"
      class="grid flex-1 place-items-center gap-3 py-10 text-sm text-muted"
    >
      <span class="flex items-center gap-2">
        <KSpinner class="size-4 text-dimmed" />
        Reading the repository
      </span>
    </div>
    <template v-else-if="repo">
      <KAlertBanner
        v-if="unreadable"
        tone="warning"
        icon="i-lucide-triangle-alert"
        class="my-2 flex-none"
      >
        Knecht could not read this repository, so nothing is filled in.
      </KAlertBanner>
      <KSettingRow
        v-if="detected?.source === 'generated'"
        label="Environment"
        hint="Detected from the repository."
        :from-repo="stackLocked(resolved)"
      >
        <KStackFields
          v-model="stack"
          :detected="detected"
          :resolved="resolved"
        />
      </KSettingRow>
      <KSettingRow
        label="Env variables"
        hint="Paste your local .env to fill all values at once."
      >
        <KEnvFill
          v-model="form.envText"
          @fill="vars => form = withPastedEnv(form, repoSetup, vars)"
        />
      </KSettingRow>
      <KSettingRow
        v-if="resolved.hasDb.value"
        label="Database dump"
        hint="A .sql, .sql.gz or .zip file."
      >
        <div
          ref="dumpBox"
          class="flex max-h-80 scroll-mb-4 flex-col"
        >
          <KDumpFlow
            ref="dumpFlow"
            v-model:project="project"
            :active="active"
            :pending="pendingDump"
            @pick="file => emit('pickDump', file)"
            @clear="emit('clearDump')"
          />
        </div>
      </KSettingRow>
    </template>
  </div>
</template>
