<script setup lang="ts">
import { liveTopics } from '#shared/utils/live-topics'
import { sessionWorkspacePath } from '#shared/utils/routes'
import { PREVIEW_FORWARD_PORT } from '#shared/utils/preview-host'
import { DDEV_DATABASE_GROUPS, REPO_CONFIG_FILE, formatDatabase, fromRepoConfig, projectDetectedEnv, resolveEnv, type DdevDatabase, type DetectedEnv, type EnvOverrides } from '#shared/utils/env-spec'
import { useToastError } from '~/composables/useToastError'
import { ref, computed, useTemplateRef, watch, watchEffect } from 'vue'
import { useFetch, navigateTo, $fetch } from '#imports'
import { useBranchPicker } from '~/composables/useBranchPicker'
import { useProjects } from '~/composables/useProjects'
import { useProjectDump, type DumpProject } from '~/composables/useProjectDump'
import { emptyingFailed } from '#shared/utils/dump-tables'
import { useUploads } from '~/composables/useUploads'
import { showingDbImport } from '~/composables/useDbImportToasts'
import { onLiveTopics } from '~/composables/useLiveTopics'
import { parseEnvText } from '#shared/utils/env'
import { errMsg } from '~/utils/dashboard'
import WorkflowCodeEditor from '~/components/workflow/CodeEditor.vue'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KModal from '~/components/KModal.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'
import { UIcon, USelectMenu, UFormField, UButton, UInput } from '#components'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ created: [] }>()

const toastError = useToastError()

interface ProjectRow extends DumpProject {
  fullName: string
}

type StepKey = 'repo' | 'env' | 'commands' | 'database' | 'done'

const step = ref<StepKey>('repo')
const project = ref<ProjectRow | null>(null)

const { data: repos, status: reposStatus, execute: loadRepos } = useFetch('/api/github/repos', {
  immediate: false,
  transform: rows => rows.map(r => ({ ...r, label: r.fullName, description: r.description ?? undefined })),
})

const selected = ref()
const branch = ref<string>()
watch(selected, (repo) => {
  branch.value = repo?.defaultBranch
})
const { items: branches, loading: loadingBranches } = useBranchPicker(
  () => selected.value ? `/api/github/repos/${selected.value.owner}/${selected.value.name}/branches` : null,
  () => selected.value?.defaultBranch,
)

const { data: projects } = useProjects()
const repoItems = computed(() => (repos.value ?? []).map((r) => {
  const connected = projects.value.some(p => p.repoProvider === r.repoProvider && p.repoId === r.repoId)
  return connected ? { ...r, disabled: true, description: 'Already connected' } : r
}))

const detected = ref<DetectedEnv | null>(null)
const checkingRepo = ref(false)

async function continueFromRepo() {
  if (!selected.value) return
  checkingRepo.value = true
  try {
    const meta = await $fetch(`/api/github/repos/${selected.value.owner}/${selected.value.name}/meta`, { query: { branch: branch.value } })
    detected.value = meta.ddevEnv.detected ?? null
  }
  catch {
    // Unreadable repos are treated like ddev ones; the server reads them again on create.
    detected.value = null
  }
  finally {
    checkingRepo.value = false
  }
  step.value = 'env'
}

const envText = ref('')
const bootCommands = ref('')
const devServer = ref('')
const previewPort = ref('')
const previewPortNumber = computed(() => /^\d+$/.test(previewPort.value.trim()) ? Number(previewPort.value.trim()) : null)
const commandsError = computed(() => {
  if (locked('devServer')) return undefined
  const port = previewPortNumber.value
  if (devServer.value.trim() && port === null) return 'Add the port the dev server listens on'
  if (port !== null && (port < 1 || port > 65535)) return 'The port must be between 1 and 65535'
  if (port === PREVIEW_FORWARD_PORT) return `Port ${PREVIEW_FORWARD_PORT} is reserved for the preview`
  return undefined
})

const database = ref<DdevDatabase | null>(null)
const resolvedEnv = computed(() => resolveEnv(projectDetectedEnv(detected.value ? { detected: detected.value } : null), {
  database: database.value,
  devServer: devServer.value.trim() || null,
  previewPort: previewPortNumber.value,
  bootCommands: bootCommands.value,
}))
const locked = (key: keyof EnvOverrides) => fromRepoConfig(resolvedEnv.value[key])
const setInRepo = `Set in ${REPO_CONFIG_FILE}.`
const databaseItems = [
  [{ label: 'None', value: null as DdevDatabase | null }],
  ...DDEV_DATABASE_GROUPS.map(group => group.map(value => ({ label: formatDatabase(value), value }))),
]

// The dump comes last: its upload needs the project the step before creates.
const STEPS = computed((): { key: StepKey, label: string }[] => [
  { key: 'repo', label: 'Repository' },
  { key: 'env', label: 'Environment' },
  { key: 'commands', label: 'Commands' },
  ...(resolvedEnv.value.hasDb.value ? [{ key: 'database' as const, label: 'Database' }] : []),
])
const stepIndex = computed(() => STEPS.value.findIndex(s => s.key === step.value))
const hasEnv = computed(() => !!(envText.value.trim() || database.value))
const dumpFlow = useTemplateRef('dumpFlow')
async function finishDump() {
  if (await dumpFlow.value?.run()) step.value = 'done'
}

const reachedIndex = ref(0)
watch(step, () => {
  reachedIndex.value = Math.max(reachedIndex.value, step.value === 'done' ? STEPS.value.length : stepIndex.value)
})
const canOpenStep = (i: number) => !project.value && i !== stepIndex.value && i <= reachedIndex.value
const stepComplete = (i: number) => step.value === 'done' || (i !== stepIndex.value && i < reachedIndex.value)

const { upload: dumpUpload, uploadKey, uploadUrl, settingsPath, uploadError: dumpUploadError, progress: dumpProgress, uploaded: dumpUploaded } = useProjectDump(project)
const { start: startUpload } = useUploads()
const pendingDump = ref<File | null>(null)
// The finished upload carries the started import, so the progress goes on without a gap.
watch(dumpUpload, (started) => {
  started?.promise.then(dumpUploaded, () => {})
})
onLiveTopics(() => project.value ? [liveTopics.project(project.value.id)] : [], async () => {
  if (project.value) project.value = await $fetch<ProjectRow>(`/api/projects/${project.value.id}`)
})
const doneText = computed(() => {
  if (dumpProgress.value) return null
  if (dumpUploadError.value) return `Created without the dump. ${dumpUploadError.value}`
  if (project.value?.dbBuild?.state === 'failed') {
    return emptyingFailed(project.value.dbBuild)
      ? 'Emptying the tables failed. Open the project settings to see why and try again.'
      : 'The database import failed. Open the project settings to see why and retry it.'
  }
  const imported = project.value?.dbBase ? 'Database imported. ' : ''
  return `${imported}Test the boot now to see the live preview, or open the project to look around first.`
})
watchEffect((onCleanup) => {
  const id = open.value && project.value?.id
  if (id) onCleanup(showingDbImport(id))
})

const creating = ref(false)
const createError = ref<string | null>(null)

async function create() {
  if (!selected.value) return
  creating.value = true
  createError.value = null
  const command = devServer.value.trim() || null
  try {
    project.value = await $fetch('/api/projects', {
      method: 'POST',
      body: {
        repoProvider: selected.value.repoProvider,
        repoId: selected.value.repoId,
        owner: selected.value.owner,
        name: selected.value.name,
        fullName: selected.value.fullName,
        defaultBranch: branch.value ?? selected.value.defaultBranch,
        private: selected.value.private,
        envVars: parseEnvText(envText.value),
        bootCommands: bootCommands.value,
        database: resolvedEnv.value.source === 'generated' ? database.value : null,
        devServer: command,
        previewPort: command ? previewPortNumber.value : null,
      },
    })
    emit('created')
    if (pendingDump.value && resolvedEnv.value.hasDb.value) startUpload({ key: uploadKey.value, url: uploadUrl(pendingDump.value), file: pendingDump.value, to: settingsPath.value, quiet: true })
    else step.value = 'done'
  }
  catch (e) {
    createError.value = errMsg(e, 'Failed to create the project. Please try again.')
    pendingDump.value = null
  }
  finally {
    creating.value = false
  }
}

const booting = ref(false)

async function openProject() {
  if (!project.value) return
  const id = project.value.id
  open.value = false
  await navigateTo(`/projects/${id}`)
}

async function bootAndPreview() {
  if (!project.value) return
  booting.value = true
  try {
    const run = await $fetch(`/api/projects/${project.value.id}/sessions`, {
      method: 'POST',
      body: { preview: true },
    })
    open.value = false
    await navigateTo(sessionWorkspacePath(run.projectId, run.sessionId))
  }
  catch (e) {
    booting.value = false
    toastError('Failed to test the boot', e)
  }
}

watch(open, (isOpen) => {
  if (isOpen) {
    if (!repos.value) loadRepos()
    return
  }
  step.value = 'repo'
  reachedIndex.value = 0
  project.value = null
  selected.value = undefined
  branch.value = undefined
  detected.value = null
  envText.value = ''
  bootCommands.value = ''
  devServer.value = ''
  previewPort.value = ''
  database.value = null
  createError.value = null
  pendingDump.value = null
})
</script>

<template>
  <KModal
    v-model:open="open"
    title="Set up a project"
    description="Connect a GitHub repo and add what it needs to boot."
    size="md"
    :min-height="560"
    fixed-height
  >
    <template #default>
      <div class="flex min-h-0 flex-1 flex-col">
        <div class="mb-6 flex items-center">
          <template
            v-for="(s, i) in STEPS"
            :key="s.key"
          >
            <button
              type="button"
              class="group flex items-center gap-2 enabled:cursor-pointer"
              :aria-label="s.label"
              :disabled="!canOpenStep(i)"
              @click="() => { step = s.key }"
            >
              <span
                class="grid size-6 flex-none place-items-center rounded-full border text-xs tabular-nums transition-colors"
                :class="stepComplete(i)
                  ? 'border-transparent bg-(--primary-bg) text-primary'
                  : i === stepIndex
                    ? 'border-default bg-elevated text-highlighted'
                    : 'border-muted text-dimmed'"
              >
                <UIcon
                  v-if="stepComplete(i)"
                  name="i-lucide-check"
                  class="size-3.5"
                />
                <span v-else>{{ i + 1 }}</span>
              </span>
              <span
                class="text-xs font-medium transition-colors group-enabled:group-hover:text-default"
                :class="i === stepIndex ? 'text-default' : 'hidden text-dimmed sm:inline'"
              >{{ s.label }}</span>
            </button>
            <div
              v-if="i < STEPS.length - 1"
              class="mx-2.5 h-px flex-1 bg-(--border-muted)"
            />
          </template>
        </div>

        <div
          v-if="step === 'repo'"
          class="flex flex-1 flex-col space-y-4"
        >
          <UFormField
            label="Repository"
            help="Boots from its ddev config, or from a generated one if it has none."
          >
            <USelectMenu
              v-model="selected"
              :items="repoItems"
              :loading="reposStatus === 'pending'"
              placeholder="Select a repo…"
              icon="i-simple-icons-github"
              class="w-full"
            />
          </UFormField>
          <UFormField
            label="Branch"
            help="Runs check out this branch and open pull requests against it."
          >
            <USelectMenu
              v-model="branch"
              :items="branches"
              :loading="loadingBranches"
              :disabled="!selected"
              placeholder="Branch…"
              icon="i-lucide-git-branch"
              class="w-full"
            />
          </UFormField>
        </div>

        <div
          v-else-if="step === 'env'"
          class="flex flex-1 flex-col space-y-4"
        >
          <UFormField
            label="Env variables"
            help="One KEY=value per line. Paste the project's .env. You can edit these later."
          >
            <div class="k-code-box">
              <WorkflowCodeEditor
                v-model="envText"
                lang="bash"
                :rows="6"
                :max-height="200"
                :placeholder="'DATABASE_URL=mysql://db/app\nAPI_KEY=sk-abc123'"
              />
            </div>
          </UFormField>
          <UFormField
            v-if="resolvedEnv.source === 'generated'"
            label="Database"
          >
            <template #help>
              <span
                v-if="locked('database')"
                class="text-(--status-orange)"
              >{{ setInRepo }}</span>
              <template v-else>
                Pick a database if your project needs one.
              </template>
            </template>
            <USelectMenu
              :model-value="databaseItems.flat().find(i => i.value === resolvedEnv.database.value)"
              :disabled="locked('database')"
              :items="databaseItems"
              class="w-full"
              @update:model-value="(item: { value: DdevDatabase | null } | undefined) => database = item?.value ?? null"
            />
          </UFormField>
        </div>

        <div
          v-else-if="step === 'commands'"
          class="flex flex-1 flex-col space-y-4"
        >
          <UFormField label="Boot commands">
            <template #help>
              <span
                v-if="locked('bootCommands')"
                class="text-(--status-orange)"
              >{{ setInRepo }}</span>
              <template v-else>
                Commands that need to run to start a preview environment.
              </template>
            </template>
            <div class="k-code-box">
              <WorkflowCodeEditor
                :model-value="resolvedEnv.bootCommands.value"
                :disabled="locked('bootCommands')"
                lang="bash"
                :rows="6"
                :max-height="200"
                placeholder="composer install"
                @update:model-value="bootCommands = $event ?? ''"
              />
            </div>
          </UFormField>
          <UFormField
            label="Dev server"
            :error="commandsError"
          >
            <template #help>
              <span
                v-if="locked('devServer')"
                class="text-(--status-orange)"
              >{{ setInRepo }}</span>
              <template v-else>
                Starts your dev server, for example for Vite hot reloading, on the port it listens on.
              </template>
            </template>
            <div class="grid grid-cols-[1fr_7rem] gap-2">
              <div class="k-code-box">
                <WorkflowCodeEditor
                  :model-value="locked('devServer') ? resolvedEnv.devServer.value ?? '' : devServer"
                  :disabled="locked('devServer')"
                  lang="bash"
                  :rows="1"
                  placeholder="npm run dev"
                  @update:model-value="devServer = $event ?? ''"
                />
              </div>
              <UInput
                :model-value="locked('previewPort') ? String(resolvedEnv.previewPort.value) : previewPort"
                :disabled="locked('previewPort')"
                placeholder="Port"
                aria-label="Port"
                inputmode="numeric"
                @update:model-value="previewPort = $event"
              />
            </div>
          </UFormField>
          <KAlertBanner
            v-if="createError"
            icon="i-lucide-triangle-alert"
          >
            {{ createError }}
          </KAlertBanner>
        </div>

        <div
          v-else-if="step === 'database'"
          class="flex min-h-0 flex-1 flex-col gap-4"
        >
          <KDumpFlow
            ref="dumpFlow"
            v-model:project="project"
            active
            :pending="pendingDump"
            @pick="file => { pendingDump = file; create() }"
            @clear="() => { pendingDump = null }"
          />
          <KAlertBanner
            v-if="createError"
            icon="i-lucide-triangle-alert"
          >
            {{ createError }}
          </KAlertBanner>
        </div>

        <div
          v-else
          class="flex flex-1 flex-col items-center justify-center gap-4 py-2 text-center"
        >
          <span class="grid size-12 place-items-center rounded-full bg-(--primary-bg) text-primary">
            <UIcon
              name="i-lucide-check"
              class="size-6"
            />
          </span>
          <div>
            <p class="text-sm font-medium text-highlighted">
              {{ project?.fullName.split('/').pop() }} is ready
            </p>
            <p
              v-if="doneText"
              class="mx-auto mt-1 max-w-80 text-sm text-muted"
            >
              {{ doneText }}
            </p>
          </div>
          <KDumpProgress
            v-if="dumpProgress"
            class="max-w-64"
            :progress="dumpProgress"
            compact
          />
        </div>
      </div>
    </template>
    <template #footer>
      <UButton
        v-if="step === 'repo'"
        size="lg"
        label="Continue"
        color="primary"
        :loading="checkingRepo"
        :disabled="!selected"
        @click="continueFromRepo"
      />
      <UButton
        v-else-if="step === 'env'"
        size="lg"
        :label="hasEnv ? 'Continue' : 'Skip'"
        :color="hasEnv ? 'primary' : 'neutral'"
        :variant="hasEnv ? 'solid' : 'subtle'"
        @click="() => { step = 'commands' }"
      />
      <UButton
        v-else-if="step === 'commands' && resolvedEnv.hasDb.value"
        size="lg"
        label="Continue"
        color="primary"
        :disabled="!!commandsError"
        @click="() => { step = 'database' }"
      />
      <UButton
        v-else-if="step === 'commands' || (step === 'database' && !project)"
        size="lg"
        label="Create project"
        color="primary"
        :loading="creating"
        :disabled="!!commandsError"
        @click="create"
      />
      <template v-else-if="step === 'database'">
        <span
          v-if="dumpFlow?.canEmpty && dumpFlow.selected.length"
          class="me-auto text-sm tabular-nums text-muted"
        >{{ dumpFlow.summary }}</span>
        <UButton
          v-if="dumpFlow?.importing || (dumpFlow?.canEmpty && dumpFlow.selected.length)"
          size="lg"
          color="primary"
          :label="dumpFlow.action"
          :loading="dumpFlow.emptying"
          @click="finishDump"
        />
        <UButton
          v-else
          size="lg"
          color="neutral"
          variant="subtle"
          :label="dumpFlow?.hasDump ? 'Continue' : 'Skip'"
          @click="() => { step = 'done' }"
        />
      </template>
      <template v-else>
        <UButton
          size="lg"
          color="neutral"
          variant="subtle"
          label="Open project"
          @click="openProject"
        />
        <UButton
          size="lg"
          color="primary"
          label="Test boot"
          :loading="booting"
          :disabled="!!dumpProgress"
          @click="bootAndPreview"
        />
      </template>
    </template>
  </KModal>
</template>
