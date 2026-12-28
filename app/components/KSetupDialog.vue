<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'
import { computed, nextTick, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { envVarsToText, mergeEnvVars, parseEnvText, type EnvVar } from '#shared/utils/env'
import { liveTopics } from '#shared/utils/live-topics'
import { fromRepoConfig, projectDetectedEnv, resolveEnv, type DetectedEnv, type EnvOverrides } from '#shared/utils/env-spec'
import { sessionWorkspacePath } from '#shared/utils/routes'
import type { ProjectSetup } from '#shared/utils/setup'
import { $fetch, navigateTo, useFetch, useToast } from '#imports'
import { useBranchPicker } from '~/composables/useBranchPicker'
import { showingDbImport } from '~/composables/useDbImportToasts'
import { invalidate, onLiveTopics } from '~/composables/useLiveTopics'
import { useProjectDump } from '~/composables/useProjectDump'
import { useProjects } from '~/composables/useProjects'
import { useStickToBottom } from '~/composables/useStickToBottom'
import { useUploads } from '~/composables/useUploads'
import { errMsg } from '~/utils/dashboard'
import { devServerError, parsePort } from '~/utils/dev-server'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KModal from '~/components/KModal.vue'
import KSetupForm, { type SetupForm } from '~/components/KSetupForm.vue'
import KSetupPreview from '~/components/KSetupPreview.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'

type Project = InternalApi['/api/projects/:id']['get']

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ projectId?: number }>()

const toast = useToast()

const view = ref<'form' | 'preview'>('form')

const scroller = useTemplateRef<HTMLElement>('scroller')
const content = useTemplateRef<HTMLElement>('content')
const contentHeight = ref(0)
watchEffect((onCleanup) => {
  if (!content.value) return
  const observer = new ResizeObserver(([entry]) => contentHeight.value = entry!.contentRect.height)
  observer.observe(content.value)
  onCleanup(() => observer.disconnect())
})
// Follows what happens while Knecht works. What it asks and the result scroll themselves into view, the form starts at its top.
const { stick, onScroll } = useStickToBottom(scroller, () => view.value === 'preview' && setup.value?.status === 'working' && contentHeight.value)
watch(view, (next) => {
  stick.value = next === 'preview'
  if (!stick.value) void nextTick(() => scroller.value?.scrollTo({ top: 0 }))
}, { flush: 'sync' })

const emptyForm = (): SetupForm => ({
  envText: '',
  phpVersion: null,
  nodeVersion: null,
  packageManager: null,
  database: null,
  bootCommands: '',
  devServer: '',
  previewPort: '',
  sharedFolders: '',
  urlMode: 'env',
})

const project = ref<Project | null>(null)
const setup = ref<ProjectSetup | null>(null)
const form = ref<SetupForm>(emptyForm())
const opening = ref(false)
const busy = ref(false)
const failure = ref<string | null>(null)

const { data: repos, status: reposStatus, execute: loadRepos } = useFetch('/api/github/repos', { immediate: false })
const { data: projects } = useProjects()
const repoItems = computed(() => (repos.value ?? []).map((repo) => {
  const connected = projects.value.some(p => p.repoProvider === repo.repoProvider && p.repoId === repo.repoId)
  return { ...repo, label: repo.fullName, description: connected ? 'Already connected' : repo.description ?? undefined, disabled: connected }
}))
type Repo = (typeof repoItems.value)[number]
const picked = ref<Repo>()
const repo = computed(() => project.value
  ? { ...project.value, label: project.value.fullName }
  : picked.value)

const branch = ref<string>()
const { items: branches, loading: loadingBranches } = useBranchPicker(
  () => repo.value ? `/api/github/repos/${repo.value.fullName}/branches` : null,
  () => picked.value?.defaultBranch ?? project.value?.defaultBranch,
)

const detected = ref<DetectedEnv | null>(null)
const suggestedEnvVars = ref<EnvVar[]>([])
const suggestedEnvText = computed(() => envVarsToText(suggestedEnvVars.value))
const suggestedBootCommands = ref('')
const suggestedDevServer = ref<{ command: string, port: number } | null>(null)
const reading = ref(false)
const unreadable = ref(false)
let reads = 0
let resumed = false
// Empty values are not saved, but still show what is missing.
function withUnset(vars: EnvVar[]): string {
  const saved = new Set(vars.map(v => v.key))
  return envVarsToText(mergeEnvVars(suggestedEnvVars.value.filter(v => !v.value || saved.has(v.key)), vars))
}
async function readRepo(fullName: string, ref: string | undefined) {
  const read = ++reads
  reading.value = true
  const meta = await $fetch<InternalApi['/api/github/repos/:owner/:name/meta']['get']>(`/api/github/repos/${fullName}/meta`, { query: { branch: ref } }).catch(() => null)
  if (read !== reads) return
  reading.value = false
  unreadable.value = !meta
  // An unreadable repo is treated like one with ddev; the server reads it again.
  detected.value = projectDetectedEnv(meta?.ddevEnv)
  const nextEnvVars = meta?.suggestedEnvVars ?? []
  const nextBoot = meta?.suggestedBootCommands ?? ''
  const nextServer = meta?.suggestedDevServer ?? null
  if (!resumed) {
    const prevServer = suggestedDevServer.value
    const untouchedServer = form.value.devServer === (prevServer?.command ?? '') && form.value.previewPort === (prevServer ? String(prevServer.port) : '')
    form.value = {
      ...form.value,
      ...(form.value.envText === suggestedEnvText.value && { envText: envVarsToText(nextEnvVars) }),
      ...(form.value.bootCommands === suggestedBootCommands.value && { bootCommands: nextBoot }),
      ...(untouchedServer && { devServer: nextServer?.command ?? '', previewPort: nextServer ? String(nextServer.port) : '' }),
    }
  }
  suggestedEnvVars.value = nextEnvVars
  suggestedBootCommands.value = nextBoot
  suggestedDevServer.value = nextServer
  if (resumed) form.value.envText = withUnset(parseEnvText(form.value.envText))
  resumed = false
}

watch(picked, (next) => {
  branch.value = next?.defaultBranch
  form.value = emptyForm()
  detected.value = null
  suggestedEnvVars.value = []
  suggestedBootCommands.value = ''
  suggestedDevServer.value = null
})
watch([() => repo.value?.fullName, branch], ([fullName]) => {
  if (fullName) void readRepo(fullName, branch.value)
})

function formOverrides(skip: (key: keyof EnvOverrides) => boolean): Partial<EnvOverrides> {
  const all: Partial<EnvOverrides> = {
    phpVersion: form.value.phpVersion,
    nodeVersion: form.value.nodeVersion,
    packageManager: form.value.packageManager,
    database: form.value.database,
    bootCommands: form.value.bootCommands,
    devServer: form.value.devServer.trim() || null,
    previewPort: form.value.devServer.trim() ? parsePort(form.value.previewPort) : null,
    // Both are only shown once the agent has set them.
    ...(project.value && {
      sharedFolders: form.value.sharedFolders.split('\n').map(folder => folder.trim()).filter(Boolean),
      urlMode: form.value.urlMode,
    }),
  }
  return Object.fromEntries(Object.entries(all).filter(([key]) => !skip(key as keyof EnvOverrides))) as Partial<EnvOverrides>
}

const resolved = computed(() => resolveEnv(detected.value ?? projectDetectedEnv(null), formOverrides(() => false)))
const fromRepo = (key: keyof EnvOverrides) => fromRepoConfig(resolved.value[key])
const settings = () => {
  const overrides = formOverrides(fromRepo)
  const envVars = parseEnvText(form.value.envText).filter(v => v.value)
  // Unreadable values stay as they are until someone enters new ones.
  return project.value?.envVars === null && !envVars.length ? overrides : { ...overrides, envVars }
}
const invalid = computed(() => fromRepo('devServer') ? undefined : devServerError(form.value.devServer, form.value.previewPort))

async function attempt(fallback: string, work: () => Promise<void>) {
  busy.value = true
  failure.value = null
  try {
    await work()
  }
  catch (e) {
    failure.value = errMsg(e, fallback)
  }
  finally {
    busy.value = false
  }
}

async function saveProject() {
  if (project.value) {
    await $fetch(`/api/projects/${project.value.id}`, { method: 'PATCH', body: { ...settings(), defaultBranch: branch.value } })
    project.value = await $fetch<Project>(`/api/projects/${project.value.id}`)
    return
  }
  const { repoProvider, repoId, owner, name, fullName, defaultBranch, private: isPrivate } = picked.value!
  const created = await $fetch('/api/projects', {
    method: 'POST',
    body: { repoProvider, repoId, owner, name, fullName, private: isPrivate, defaultBranch: branch.value ?? defaultBranch, ...settings() },
  })
  project.value = await $fetch<Project>(`/api/projects/${created.id}`)
  // Knecht picks it by the framework.
  form.value.urlMode = project.value.urlMode
  await invalidate(liveTopics.projects)
}

const { upload: dumpUpload, uploadKey, uploadUrl, settingsPath, uploaded: dumpUploaded } = useProjectDump(project)
const { start: startUpload } = useUploads()
const pendingDump = ref<File | null>(null)
watch(dumpUpload, (started) => {
  started?.promise.then(dumpUploaded, () => {})
})
// The upload needs a project to belong to, which has a database.
async function pickDump(file: File) {
  pendingDump.value = file
  await attempt('Failed to save the project. Try again.', saveProject)
  if (pendingDump.value && !failure.value) startUpload({ key: uploadKey.value, url: uploadUrl(file), file, to: settingsPath.value, quiet: true })
  pendingDump.value = null
}

const settingsForm = useTemplateRef('settingsForm')
const test = () => attempt('Failed to start the preview. Try again.', async () => {
  // On another branch the server starts over in a new session.
  await saveProject()
  if (!await settingsForm.value?.applyDump()) return
  const id = project.value!.id
  setup.value = await $fetch<ProjectSetup>(`/api/projects/${id}/setup`, { method: 'POST', body: settings() })
  view.value = 'preview'
})

async function loadProject(id: number) {
  const [loadedProject, loadedSetup] = await Promise.all([
    $fetch<Project>(`/api/projects/${id}`),
    $fetch<ProjectSetup | null>(`/api/projects/${id}/setup`),
  ])
  project.value = loadedProject
  setup.value = loadedSetup ?? null
}

// What the agent found and the values filled in meanwhile are part of what is saved or tested next.
let tookResult = false
const takeOver = () => {
  tookResult = setup.value?.status === 'done'
  const current = project.value!
  const merged = { ...current, ...setup.value?.settings }
  form.value = {
    envText: withUnset(current.envVars ?? []),
    phpVersion: merged.phpVersion ?? null,
    nodeVersion: merged.nodeVersion ?? null,
    packageManager: merged.packageManager ?? null,
    database: merged.database ?? null,
    bootCommands: merged.bootCommands ?? '',
    devServer: merged.devServer ?? '',
    previewPort: merged.previewPort == null ? '' : String(merged.previewPort),
    sharedFolders: (merged.sharedFolders ?? []).join('\n'),
    urlMode: merged.urlMode,
  }
}
// A result that arrives while someone edits the form waits until they are back at the preview.
watch([() => setup.value?.status, view], ([status, shown]) => {
  if (status !== 'done') tookResult = false
  else if (shown === 'preview' && !tookResult) takeOver()
})

async function edit() {
  await attempt('Failed to load the setup. Try again.', () => loadProject(project.value!.id))
  if (failure.value) return
  takeOver()
  view.value = 'form'
}

const save = () => attempt('Failed to save the setup. Try again.', async () => {
  const id = project.value!.id
  const name = project.value!.name
  // The variables and the branch can change after the check as well.
  await saveProject()
  await $fetch(`/api/projects/${id}/setup/save`, { method: 'POST', body: formOverrides(fromRepo) })
  await invalidate(liveTopics.projects, liveTopics.project(id))
  if (!open.value) return
  toast.add({ title: `${name} is set up`, color: 'success' })
  open.value = false
  await navigateTo(`/projects/${id}`)
})

async function openSession() {
  open.value = false
  await navigateTo(sessionWorkspacePath(project.value!.id, setup.value!.sessionId))
}

let loads = 0
async function refresh() {
  const id = open.value && project.value?.id
  if (!id) return
  const load = ++loads
  const [latestProject, latestSetup] = await Promise.all([
    $fetch<Project>(`/api/projects/${id}`),
    $fetch<ProjectSetup | null>(`/api/projects/${id}/setup`),
  ]).catch(() => [])
  if (load !== loads || !latestProject || project.value?.id !== id) return
  project.value = latestProject
  setup.value = latestSetup ?? null
}
onLiveTopics(() => [
  ...(open.value && project.value ? [liveTopics.project(project.value.id)] : []),
  ...(open.value && setup.value ? [liveTopics.session(setup.value.sessionId)] : []),
], refresh)
watchEffect((onCleanup) => {
  const id = open.value && project.value?.id
  if (id) onCleanup(showingDbImport(id))
})

async function resume(id: number) {
  opening.value = true
  resumed = true
  await attempt('Failed to load the setup. Close this and try again.', async () => {
    await loadProject(id)
    takeOver()
    branch.value = project.value!.defaultBranch
    view.value = setup.value ? 'preview' : 'form'
  })
  opening.value = false
}
watch(open, (isOpen) => {
  if (!isOpen) return
  if (props.projectId) void resume(props.projectId)
  else void loadRepos()
}, { immediate: true })
</script>

<template>
  <KModal
    v-model:open="open"
    title="Set up a project"
    size="xl"
    :min-height="720"
    fixed-height
  >
    <template #default>
      <KAlertBanner
        v-if="failure"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="mb-4 flex-none"
      >
        {{ failure }}
      </KAlertBanner>
      <div
        ref="scroller"
        class="k-scrollbar-slim -ms-1 -me-4 min-h-0 [container-type:size] flex-1 overflow-y-auto ps-1 pe-2.5 pb-2 [scrollbar-gutter:stable]"
        @scroll="onScroll"
      >
        <div
          ref="content"
          class="grid min-h-full grid-cols-1"
        >
          <KSpinner
            v-if="opening"
            class="mx-auto my-16 size-5 text-dimmed"
          />
          <template v-else>
            <!-- Kept while the preview shows, or the tables picked for emptying were lost on the way back. -->
            <KSetupForm
              v-show="view === 'form'"
              ref="settingsForm"
              v-model:branch="branch"
              v-model:form="form"
              v-model:project="project"
              :repo="repo"
              :repos="repoItems"
              :loading-repos="reposStatus === 'pending'"
              :repo-locked="!!project"
              :branches="branches"
              :loading-branches="loadingBranches"
              :detected="detected"
              :resolved="resolved"
              :reading="reading"
              :unreadable="unreadable"
              :active="open"
              :pending-dump="pendingDump"
              :suggested-env-text="suggestedEnvText"
              :suggested-boot-commands="suggestedBootCommands"
              :suggested-dev-server="suggestedDevServer"
              @update:repo="picked = $event as Repo | undefined"
              @pick-dump="pickDump"
              @clear-dump="pendingDump = null"
            />
            <KSetupPreview
              v-if="view === 'preview' && setup && project"
              :project="project"
              :setup="setup"
              @changed="refresh"
            />
          </template>
        </div>
      </div>
    </template>
    <template #footer>
      <template v-if="view === 'form'">
        <div class="me-auto flex items-center gap-3">
          <UButton
            v-if="setup"
            size="lg"
            color="neutral"
            variant="subtle"
            label="Show preview"
            :disabled="busy || opening"
            @click="view = 'preview'"
          />
          <span
            v-if="settingsForm?.dumpSummary"
            class="text-sm tabular-nums text-muted"
          >{{ settingsForm.dumpSummary }}</span>
        </div>
        <UButton
          size="lg"
          color="primary"
          label="Set up preview"
          :loading="busy"
          :disabled="!repo || !detected || reading || !!invalid || !!dumpUpload || !!pendingDump"
          @click="test"
        />
      </template>
      <template v-else-if="setup">
        <UButton
          size="lg"
          color="neutral"
          variant="subtle"
          label="Back"
          class="me-auto"
          :class="{ 'max-sm:hidden': setup.status === 'done' }"
          :disabled="busy"
          @click="edit"
        />
        <UButton
          size="lg"
          color="neutral"
          variant="subtle"
          label="Open session"
          @click="openSession"
        />
        <UButton
          v-if="setup.status === 'done'"
          size="lg"
          color="primary"
          label="Finish setup"
          :loading="busy"
          :disabled="!!invalid"
          @click="save"
        />
      </template>
    </template>
  </KModal>
</template>
