<script setup lang="ts">
import type { InternalApi } from 'nitropack/types'
import { computed, nextTick, ref, useTemplateRef, watch, watchEffect } from 'vue'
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
import { devServerError } from '~/utils/dev-server'
import { emptyForm, formSettings, guessedForm, projectForm, repoSetup, UNREAD_REPO, type RepoSetup } from '~/utils/setup-form'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KModal from '~/components/KModal.vue'
import KSetupInput from '~/components/KSetupInput.vue'
import KSetupPreview from '~/components/KSetupPreview.vue'
import KSetupReview from '~/components/KSetupReview.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UIcon } from '#components'

type Project = InternalApi['/api/projects/:id']['get']

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{ projectId?: number }>()

const toast = useToast()

const STEPS = [
  { key: 'input', label: 'Input' },
  { key: 'review', label: 'Setup' },
  { key: 'preview', label: 'Preview' },
] as const
type StepKey = (typeof STEPS)[number]['key']
const step = ref<StepKey>('input')
const stepIndex = computed(() => STEPS.findIndex(s => s.key === step.value))

const scroller = useTemplateRef<HTMLElement>('scroller')
const content = useTemplateRef<HTMLElement>('content')
const contentHeight = ref(0)
watchEffect((onCleanup) => {
  if (!content.value) return
  const observer = new ResizeObserver(([entry]) => contentHeight.value = entry!.contentRect.height)
  observer.observe(content.value)
  onCleanup(() => observer.disconnect())
})
// The preview step follows what happens, the others are forms and start at their top.
const { stick, onScroll } = useStickToBottom(scroller, () => step.value === 'preview' && contentHeight.value)
watch(step, (next) => {
  stick.value = next === 'preview'
  if (!stick.value) void nextTick(() => scroller.value?.scrollTo({ top: 0 }))
}, { flush: 'sync' })

const project = ref<Project | null>(null)
const setup = ref<ProjectSetup | null>(null)
const form = ref(emptyForm())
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
const found = ref<RepoSetup>(UNREAD_REPO)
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
  const previous = found.value
  found.value = meta ? repoSetup(meta) : UNREAD_REPO
  return { previous }
}

watch(picked, (next) => {
  branch.value = next?.defaultBranch
  form.value = emptyForm()
  found.value = UNREAD_REPO
  detected.value = null
})
// A resumed setup starts from what it has saved, not from the guess.
let resumed = false
watch([() => repo.value?.fullName, branch], async ([fullName]) => {
  if (!fullName) return
  const read = await readRepo(fullName, branch.value)
  if (!read) return
  if (resumed) takeOver()
  else form.value = guessedForm(form.value, found.value, read.previous)
  resumed = false
})

const resolved = computed(() => resolveEnv(detected.value ?? projectDetectedEnv(null), formSettings(form.value, () => false)))
const fromRepo = (key: keyof EnvOverrides) => fromRepoConfig(resolved.value[key])
const settings = () => {
  const { envVars, ...rest } = formSettings(form.value, fromRepo)
  // Unreadable values stay as they are until someone enters new ones.
  return project.value?.envVars === null && !envVars.length ? rest : { ...rest, envVars }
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

const input = useTemplateRef('input')
const next = () => attempt('Failed to save the project. Try again.', async () => {
  await saveProject()
  if (await input.value?.applyDump()) step.value = 'review'
})

const { upload: dumpUpload, uploadKey, uploadUrl, settingsPath, uploaded: dumpUploaded } = useProjectDump(project)
const { start: startUpload } = useUploads()
const pendingDump = ref<File | null>(null)
watch(dumpUpload, (started) => {
  started?.promise.then(dumpUploaded, () => {})
})
// The upload needs a project to belong to.
async function pickDump(file: File) {
  pendingDump.value = file
  await attempt('Failed to create the project. Try again.', saveProject)
  if (project.value) startUpload({ key: uploadKey.value, url: uploadUrl(file), file, to: settingsPath.value, quiet: true })
  pendingDump.value = null
}

const test = () => attempt('Failed to start the preview. Try again.', async () => {
  const id = project.value!.id
  setup.value = await $fetch<ProjectSetup>(`/api/projects/${id}/setup/test`, { method: 'POST', body: settings() })
  step.value = 'preview'
})

// The form still holds the settings from before the agent's changes.
const testAgain = () => attempt('Failed to start the preview. Try again.', async () => {
  const id = project.value!.id
  await loadProject(id)
  takeOver()
  setup.value = await $fetch<ProjectSetup>(`/api/projects/${id}/setup/test`, { method: 'POST', body: settings() })
})

async function loadProject(id: number) {
  const [loadedProject, loadedSetup] = await Promise.all([
    $fetch<Project>(`/api/projects/${id}`),
    $fetch<ProjectSetup | null>(`/api/projects/${id}/setup`),
  ])
  project.value = loadedProject
  setup.value = loadedSetup ?? null
}
// The agent's changes and the values filled in during the test are part of the next one.
const takeOver = () => {
  form.value = projectForm(project.value!, found.value, setup.value?.changes)
}

async function goTo(key: StepKey) {
  failure.value = null
  if (step.value === 'preview') {
    await attempt('Failed to load the setup. Try again.', () => loadProject(project.value!.id))
    if (failure.value) return
    takeOver()
  }
  step.value = key
}
const reachable = (key: StepKey) => key === 'input' || (key === 'review' ? !!project.value : !!setup.value)

const save = () => attempt('Failed to save the setup. Try again.', async () => {
  const id = project.value!.id
  const name = project.value!.name
  await $fetch(`/api/projects/${id}/setup/save`, { method: 'POST' })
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
    branch.value = project.value!.defaultBranch
    step.value = setup.value ? 'preview' : 'review'
  })
  opening.value = false
}
watch(open, (isOpen) => {
  if (!isOpen) return
  if (props.projectId) void resume(props.projectId)
  else void loadRepos()
}, { immediate: true })

const title = computed(() => project.value && step.value !== 'input' ? `Setting up ${project.value.name}` : 'Set up a project')
</script>

<template>
  <KModal
    v-model:open="open"
    :title="title"
    size="lg"
    :min-height="560"
    fixed-height
  >
    <template #default>
      <ol
        class="mb-6 flex flex-none items-center"
        aria-label="Steps"
      >
        <li
          v-for="(s, i) in STEPS"
          :key="s.key"
          class="flex items-center"
          :class="i ? 'flex-1' : ''"
          :aria-current="s.key === step ? 'step' : undefined"
        >
          <span
            v-if="i"
            class="mx-2.5 h-px flex-1 bg-(--border-muted)"
          />
          <button
            type="button"
            class="flex items-center gap-2 rounded-sm text-sm font-medium transition-colors enabled:cursor-pointer enabled:hover:text-highlighted"
            :class="s.key === step ? 'text-default' : 'text-muted'"
            :disabled="s.key === step || busy || !reachable(s.key)"
            @click="goTo(s.key)"
          >
            <span
              class="grid size-6 flex-none place-items-center rounded-full border text-xs tabular-nums"
              :class="i < stepIndex
                ? 'border-transparent bg-(--primary-bg) text-primary'
                : i === stepIndex ? 'border-default bg-elevated text-highlighted' : 'border-muted'"
            >
              <UIcon
                v-if="i < stepIndex"
                name="i-lucide-check"
                class="size-3.5"
              />
              <template v-else>{{ i + 1 }}</template>
            </span>
            {{ s.label }}
          </button>
        </li>
      </ol>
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
        class="-mx-1 min-h-0 [container-type:size] flex-1 overflow-y-auto px-1 pb-2"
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
            <!-- Kept while the other steps show, or the tables picked for emptying were lost on the way back. -->
            <KSetupInput
              v-show="step === 'input'"
              ref="input"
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
              :repo-setup="found"
              :reading="reading"
              :unreadable="unreadable"
              :active="open"
              :pending-dump="pendingDump"
              @update:repo="picked = $event as Repo | undefined"
              @pick-dump="pickDump"
              @clear-dump="pendingDump = null"
            />
            <KSpinner
              v-if="step === 'review' && reading"
              class="mx-auto my-16 size-5 text-dimmed"
            />
            <KSetupReview
              v-else-if="step === 'review' && project"
              v-model:form="form"
              :project="project"
              :resolved="resolved"
              :repo-setup="found"
            />
            <KSetupPreview
              v-if="step === 'preview' && setup"
              v-model:project="project"
              :setup="setup"
              :busy="busy"
              @changed="refresh"
              @boot="testAgain"
            />
          </template>
        </div>
      </div>
    </template>
    <template #footer>
      <template v-if="step === 'input'">
        <span
          v-if="input?.dumpSummary"
          class="me-auto text-sm tabular-nums text-muted"
        >{{ input.dumpSummary }}</span>
        <UButton
          size="lg"
          label="Continue"
          color="primary"
          :loading="busy"
          :disabled="!repo || reading || !detected"
          @click="next"
        />
      </template>
      <template v-else>
        <UButton
          size="lg"
          color="neutral"
          variant="subtle"
          label="Back"
          class="me-auto"
          :class="{ 'max-sm:hidden': step === 'preview' && setup?.status === 'up' }"
          :disabled="busy || opening"
          @click="goTo(step === 'preview' ? 'review' : 'input')"
        />
        <UButton
          v-if="step === 'review'"
          size="lg"
          color="primary"
          label="Test preview"
          :loading="busy"
          :disabled="!project || !!invalid || !!dumpUpload || reading"
          @click="test"
        />
        <template v-else-if="setup">
          <UButton
            size="lg"
            color="neutral"
            variant="subtle"
            label="Open session"
            @click="openSession"
          />
          <UButton
            v-if="setup.status === 'up'"
            size="lg"
            color="primary"
            label="Finish setup"
            :loading="busy"
            @click="save"
          />
        </template>
      </template>
    </template>
  </KModal>
</template>
