<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue'
import { envVarsToText, parseEnvText, type EnvVar } from '#shared/utils/env'
import { liveTopics } from '#shared/utils/live-topics'
import { fromRepoConfig, projectDetectedEnv, resolveEnv, type DetectedEnv, type EnvOverrides } from '#shared/utils/env-spec'
import { $fetch, navigateTo, useFetch } from '#imports'
import { useBranchPicker } from '~/composables/useBranchPicker'
import { showingDbImport } from '~/composables/useDbImportToasts'
import { invalidate } from '~/composables/useLiveTopics'
import { useProjectDump } from '~/composables/useProjectDump'
import { useProjects } from '~/composables/useProjects'
import { useUploads } from '~/composables/useUploads'
import { errMsg } from '~/utils/dashboard'
import { devServerError, parsePort } from '~/utils/dev-server'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KModal from '~/components/KModal.vue'
import KSetupForm, { type SetupForm } from '~/components/KSetupForm.vue'
import { UButton } from '#components'

type Project = InternalApi['/api/projects/:id']['get']

const open = defineModel<boolean>('open', { required: true })

const emptyForm = (): SetupForm => ({
  envText: '',
  phpVersion: null,
  nodeVersion: null,
  packageManager: null,
  database: null,
  bootCommands: '',
  devServer: '',
  previewPort: '',
})

const project = ref<Project | null>(null)
const form = ref<SetupForm>(emptyForm())
const busy = ref(false)
const failure = ref<string | null>(null)

const { data: repos, status: reposStatus, execute: loadRepos } = useFetch('/api/github/repos', { immediate: false })
const { data: projects } = useProjects()
const repoItems = computed(() => (repos.value ?? [])
  .filter(repo => !projects.value.some(p => p.repoProvider === repo.repoProvider && p.repoId === repo.repoId))
  .map(repo => ({ ...repo, label: repo.fullName, description: repo.description ?? undefined })))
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
  const prevServer = suggestedDevServer.value
  const untouchedServer = form.value.devServer === (prevServer?.command ?? '') && form.value.previewPort === (prevServer ? String(prevServer.port) : '')
  form.value = {
    ...form.value,
    ...(form.value.envText === suggestedEnvText.value && { envText: envVarsToText(nextEnvVars) }),
    ...(form.value.bootCommands === suggestedBootCommands.value && { bootCommands: nextBoot }),
    ...(untouchedServer && { devServer: nextServer?.command ?? '', previewPort: nextServer ? String(nextServer.port) : '' }),
  }
  suggestedEnvVars.value = nextEnvVars
  suggestedBootCommands.value = nextBoot
  suggestedDevServer.value = nextServer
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
  }
  return Object.fromEntries(Object.entries(all).filter(([key]) => !skip(key as keyof EnvOverrides))) as Partial<EnvOverrides>
}

const resolved = computed(() => resolveEnv(detected.value ?? projectDetectedEnv(null), formOverrides(() => false)))
const fromRepo = (key: keyof EnvOverrides) => fromRepoConfig(resolved.value[key])
// Only a variable that is saved already can be empty on purpose. Any other empty one is missing, and the agent asks for it.
function formEnvVars(): EnvVar[] {
  const saved = new Set(project.value?.envVars?.map(v => v.key))
  return parseEnvText(form.value.envText).filter(v => v.value || saved.has(v.key))
}
function settings() {
  const overrides = formOverrides(fromRepo)
  const envVars = formEnvVars()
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
// The setup itself runs on the page of the project.
async function setUp() {
  let left = false
  await attempt('Failed to start the setup. Try again.', async () => {
    await saveProject()
    if (!await settingsForm.value?.applyDump()) return
    const id = project.value!.id
    try {
      await $fetch(`/api/projects/${id}/setup`, { method: 'POST', body: settings() })
    }
    catch (e) {
      // They are being emptied already.
      settingsForm.value?.closeTables()
      throw e
    }
    await invalidate(liveTopics.project(id))
    await navigateTo(`/projects/${id}`)
    left = true
  })
  // The list stays behind the dialog until the page of the project has loaded, so the dialog
  // leaves with the list instead of closing over it.
  if (left) busy.value = true
}

watchEffect((onCleanup) => {
  const id = open.value && project.value?.id
  if (id) onCleanup(showingDbImport(id))
})
watch(open, isOpen => isOpen && void loadRepos(), { immediate: true })
</script>

<template>
  <KModal
    v-model:open="open"
    title="Set up a project"
    size="lg"
    :min-height="640"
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
      <div class="k-scrollbar-slim -ms-1 -me-4 min-h-0 flex-1 overflow-y-auto ps-1 pe-2.5 pb-2 [container-type:size] [scrollbar-gutter:stable] sm:mt-1">
        <KSetupForm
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
      </div>
    </template>
    <template #footer>
      <UButton
        size="lg"
        color="primary"
        label="Set up project"
        :loading="busy"
        :disabled="!repo || !detected || reading || !!invalid || !!dumpUpload || !!pendingDump"
        @click="setUp"
      />
    </template>
  </KModal>
</template>
