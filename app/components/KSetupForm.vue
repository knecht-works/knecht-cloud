<script setup lang="ts" generic="T extends DumpProject">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { parseEnvText } from '#shared/utils/env'
import { fromRepoConfig, type DetectedEnv, type ResolvedEnv, type StackOverrides } from '#shared/utils/env-spec'
import type { DumpProject } from '~/composables/useProjectDump'
import KAlertBanner from '~/components/KAlertBanner.vue'
import { devServerError } from '~/utils/dev-server'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KEnvFill from '~/components/KEnvFill.vue'
import KSetupAdvanced from '~/components/KSetupAdvanced.vue'
import KSetupStep, { type SetupStepState } from '~/components/KSetupStep.vue'
import { UButton, UIcon, USelectMenu } from '#components'

export interface SetupRepo {
  label: string
}

export interface SetupForm extends StackOverrides {
  envText: string
  bootCommands: string
  devServer: string
  previewPort: string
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

const envVars = computed(() => parseEnvText(form.value.envText))
const envState = computed((): SetupStepState => {
  if (!known.value) return 'waiting'
  if (!envVars.value.some(v => v.value)) return 'open'
  return form.value.envText === props.suggestedEnvText ? 'suggested' : 'done'
})

// What Knecht fills in itself stays folded away until someone wants to change it.
const advancedOpen = ref(false)
// A mistake in there keeps the setup from starting, so it must not hide.
const showsAdvanced = computed(() => advancedOpen.value
  || (!fromRepoConfig(props.resolved.devServer) && !!devServerError(form.value.devServer, form.value.previewPort)))
const advancedToggle = useTemplateRef<HTMLElement>('advancedToggle')
async function toggleAdvanced() {
  advancedOpen.value = !showsAdvanced.value
  if (!advancedOpen.value) return
  await nextTick()
  advancedToggle.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

const dumpFlow = useTemplateRef('dumpFlow')
const dumpBox = useTemplateRef('dumpBox')
watch(() => dumpFlow.value?.choosing && dumpFlow.value.canEmpty, (open) => {
  if (open) dumpBox.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}, { flush: 'post' })
defineExpose({
  closeTables: () => dumpFlow.value?.close(),
  // Empties the chosen tables, or imports the dump as it is. False when that did not start.
  applyDump: async () => {
    const flow = dumpFlow.value
    return !flow || !(flow.importing || (flow.canEmpty && flow.selected.length)) || await flow.run()
  },
})
</script>

<template>
  <div class="flex h-[100cqh] flex-col [--step-control:calc(50%+0.375rem)]">
    <!-- A group of their own, so the last step ends the line that connects them. -->
    <div class="contents">
      <KSetupStep
        label="Repository"
        hint="Pull requests target the selected branch."
        :state="repo ? 'done' : 'missing'"
      >
        <div class="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <USelectMenu
            v-model="repo"
            :items="repos"
            :loading="loadingRepos"
            :disabled="repoLocked"
            placeholder="Select a repo"
            aria-label="Repository"
            icon="i-simple-icons-github"
            class="w-full"
          >
            <template
              v-if="loadingRepos || !repos.length"
              #empty
            >
              {{ loadingRepos ? 'Loading repositories' : 'No repositories left to connect' }}
            </template>
          </USelectMenu>
          <USelectMenu
            v-model="branch"
            :items="branches"
            :loading="loadingBranches"
            :disabled="!repo"
            placeholder="Branch"
            aria-label="Branch"
            icon="i-lucide-git-branch"
            class="w-full"
          >
            <template
              v-if="loadingBranches"
              #empty
            >
              Loading branches
            </template>
          </USelectMenu>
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
        label="Env variables"
        hint="Paste your local .env to fill all values at once."
        :state="envState"
      >
        <KEnvFill
          v-model="form.envText"
          :loading="reading"
          :disabled="!known"
        />
      </KSetupStep>
      <KSetupStep
        v-if="!known || resolved.hasDb.value"
        label="Database dump"
        hint="Optional. A .sql, .sql.gz or .zip file."
        :state="!known ? 'waiting' : dumpFlow?.hasDump ? 'done' : 'open'"
        :fit="dumpFlow?.canEmpty && dumpFlow.choosing"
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
            background
            @pick="emit('pickDump', $event)"
            @clear="emit('clearDump')"
          >
            <template #empty="{ choose }">
              <UButton
                label="Choose dump"
                color="neutral"
                variant="subtle"
                class="self-start @2xl:self-end"
                :disabled="!known"
                @click="choose"
              />
            </template>
          </KDumpFlow>
        </div>
      </KSetupStep>
    </div>
    <div
      ref="advancedToggle"
      class="flex flex-none scroll-mt-1 items-center gap-3 pt-4.5"
    >
      <span class="h-0 flex-1 border-t border-muted" />
      <button
        type="button"
        class="flex items-center gap-1.5 rounded-sm text-sm text-muted transition-colors enabled:hover:text-highlighted disabled:text-dimmed"
        :aria-expanded="showsAdvanced"
        :disabled="!known"
        @click="toggleAdvanced"
      >
        Advanced
        <UIcon
          name="i-lucide-chevron-down"
          class="size-4 transition-transform"
          :class="showsAdvanced && 'rotate-180'"
        />
      </button>
      <span class="h-0 flex-1 border-t border-muted" />
    </div>
    <div
      v-if="showsAdvanced"
      class="flex-none pt-4.5 pb-2"
    >
      <KSetupAdvanced
        v-model:form="form"
        :detected="detected"
        :resolved="resolved"
        :disabled="!known"
        :suggested-boot-commands="suggestedBootCommands"
        :suggested-dev-server="suggestedDevServer"
      />
    </div>
  </div>
</template>
