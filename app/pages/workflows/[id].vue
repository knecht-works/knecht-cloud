<script setup lang="ts">
import { liveTopics } from '#shared/utils/live-topics'
import { ensureStepIds, flattenSteps, WORKFLOW_NAME_RE, type WorkflowIssue } from '#shared/utils/workflow'
import { useRoute, navigateTo, useToast, $fetch } from '#imports'
import { useToastError } from '~/composables/useToastError'
import { useNow } from '~/composables/useNow'
import { computed, reactive, ref, shallowRef, nextTick, onMounted, toRaw, watch, provide, onUnmounted } from 'vue'
import { useWorkflows, useTriggers } from '~/composables/useWorkflows'
import { useKnechte } from '~/composables/useKnechte'
import { useProjects } from '~/composables/useProjects'
import { PROMPT_KNECHTE } from '~/utils/chat'
import { confirmKept } from '~/composables/useKeptFetch'
import type { WorkflowStep } from '~/utils/dashboard'
import type { StepIssue } from '~/utils/workflow-steps'
import { useAutosave } from '~/composables/useAutosave'
import { invalidate } from '~/composables/useLiveTopics'
import { useWorkflowTestRun } from '~/composables/useWorkflowTestRun'
import { makeStep, openIssues, workflowStepMeta, stepPristine, TRIGGER_VARS, varPathParts, baseVarGroups } from '~/utils/workflow-steps'
import { useWorkflowDnd } from '~/composables/useStepDnd'
import { buildStatusMap } from '~/utils/step-status'
import { runLogTimeline } from '~/utils/run-log'
import type { StepStatus } from '~/utils/step-status'
import { RAIL_CTX } from '~/composables/useWorkflowRail'
import { runDuration, triggerMeta } from '~/utils/dashboard'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KCodeInput from '~/components/KCodeInput.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KPageHeader from '~/components/KPageHeader.vue'
import KToggle from '~/components/KToggle.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KTriggerSegments from '~/components/KTriggerSegments.vue'
import WorkflowStepList from '~/components/workflow/StepList.vue'
import KRunLog from '~/components/KRunLog.vue'
import KPanel from '~/components/KPanel.vue'
import WorkflowStepLibrary from '~/components/workflow/StepLibrary.vue'
import WorkflowAddStep from '~/components/workflow/AddStep.vue'
import WorkflowAddButton from '~/components/workflow/AddButton.vue'
import KTriggerCreateModal from '~/components/KTriggerCreateModal.vue'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UTooltip, UIcon, UPopover, USelectMenu, UFormField, UDropdownMenu } from '#components'

const route = useRoute()
const toast = useToast()
const toastError = useToastError()
const now = useNow()

const id = computed(() => Number(route.params.id))

const { data: workflows, refresh: refreshWorkflows } = await useWorkflows()
const { data: projectRows } = useProjects()
provide(PROMPT_KNECHTE, useKnechte().data)
const projects = computed(() => projectRows.value.map(p => ({ ...p, label: p.fullName })))
const { data: allTriggers, status: triggersStatus } = useTriggers()
// A trigger added meanwhile must be known before the watcher below decides to create one.
if (route.query.trigger) await confirmKept('triggers')

const saved = computed(() => workflows.value?.find(w => w.id === id.value) ?? null)
// The search keeps this list loaded, so a workflow created a moment ago may not be in it yet.
if (import.meta.client && !saved.value) await refreshWorkflows()
const notFound = computed(() => !saved.value)

const meta = reactive({ name: '', description: '' })
const metaOriginal = ref('')
const steps = ref<WorkflowStep[]>([])
const stepsOriginal = ref('')
const checked = shallowRef<{ steps: WorkflowStep[], issues: WorkflowIssue[] }>({ steps: [], issues: [] })
const submitted = ref(false)
const openSteps = ref(new Set<WorkflowStep>())

function toggleStep(step: WorkflowStep) {
  if (openSteps.value.has(step)) openSteps.value.delete(step)
  else openSteps.value.add(step)
}

function revealStep(step: WorkflowStep) {
  openSteps.value.add(step)
  nextTick(() => document.getElementById(`step-card-${step.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
}

function stepWithId(stepId: string): WorkflowStep | undefined {
  return flattenSteps(steps.value).find(s => s.id === stepId)
}

onMounted(() => {
  const stepId = route.query.step
  if (typeof stepId !== 'string') return
  const step = stepWithId(stepId)
  if (step) revealStep(step)
})

function loadMeta() {
  meta.name = saved.value?.name ?? ''
  meta.description = saved.value?.description ?? ''
  metaOriginal.value = JSON.stringify({ ...meta })
}
function loadSteps() {
  const src = saved.value ? (saved.value.draftSteps ?? saved.value.steps) : []
  steps.value = structuredClone(ensureStepIds(toRaw(src)))
  stepsOriginal.value = JSON.stringify(steps.value)
  checked.value = { steps: JSON.parse(stepsOriginal.value), issues: saved.value?.issues ?? [] }
  openSteps.value.clear()
  // Triggers may run a version stored before its steps were refused: its issues show at once.
  submitted.value = !!saved.value?.publishedAt && !saved.value.draftSteps && !!saved.value.issues.length
}
loadMeta()
loadSteps()
watch(id, () => {
  loadMeta()
  loadSteps()
})

const nameValid = computed(() => WORKFLOW_NAME_RE.test(meta.name.trim()))

// Both originals are what was last sent, not what was last saved: going back to the old value while
// a save is in flight is an edit too.
const metaSave = useAutosave(async () => {
  metaOriginal.value = JSON.stringify({ ...meta })
  await $fetch(`/api/workflows/${id.value}`, {
    method: 'PATCH',
    body: { name: meta.name.trim(), description: meta.description },
  })
  await invalidate(liveTopics.workflows)
})
watch(meta, () => {
  if (!saved.value || (JSON.stringify({ ...meta }) === metaOriginal.value && metaSave.state.value !== 'error')) return
  if (!nameValid.value) {
    return metaSave.invalid(meta.name.trim() ? 'Name: only letters, numbers, spaces, hyphens and underscores' : 'Give the workflow a name')
  }
  metaSave.schedule()
})

const stepsJson = computed(() => JSON.stringify(steps.value))
const draftSave = useAutosave(async () => {
  stepsOriginal.value = stepsJson.value
  const draftSteps = JSON.parse(stepsOriginal.value)
  const { issues } = await $fetch<{ issues: WorkflowIssue[] }>(`/api/workflows/${id.value}`, {
    method: 'PATCH',
    body: { draftSteps },
  })
  checked.value = { steps: draftSteps, issues }
})
watch(stepsJson, (json) => {
  if (!saved.value || json === stepsOriginal.value) return
  draftSave.schedule()
})

const saveState = computed(() => {
  if (metaSave.state.value === 'error' || draftSave.state.value === 'error') return 'error' as const
  if (metaSave.state.value === 'saving' || draftSave.state.value === 'saving') return 'saving' as const
  if (metaSave.state.value === 'saved' || draftSave.state.value === 'saved') return 'saved' as const
  return 'idle' as const
})
const saveErrorText = computed(() =>
  metaSave.state.value === 'error' ? metaSave.error.value : draftSave.error.value)

const hasIncompleteEdits = computed(() => !!saved.value?.draftSteps)

const { open, project, starting, activeRun, activeRunSteps, activeRunLog, testBranch, testBranchItems, mockInputs, start, detach, retest, cancel, cancelling, retry, retrying }
  = useWorkflowTestRun<(typeof projects.value)[number]>(() => saved.value?.id, {
    beforeStart: async () => {
      if (!await draftSave.flush()) throw new Error('The last edit is not saved')
    },
    onStarted: () => openSteps.value.clear(),
  })

const mockOpen = ref(false)

const runPickerOpen = computed({
  get: () => open.value,
  set: async (isOpen: boolean) => {
    if (isOpen && !await draftSave.flush()) return
    if (isOpen && !valid.value) {
      submitted.value = true
      issuesOpen.value = true
      return
    }
    open.value = isOpen
  },
})

const editable = computed(() => !activeRun.value)

const workflowTriggers = computed(() =>
  saved.value ? (allTriggers.value ?? []).filter(t => t.workflowId === saved.value!.id) : [])
const projectChips = (names: string[]) => (names.length > 3 ? [...names.slice(0, 2), `+${names.length - 2}`] : names)
const triggerModalOpen = ref(false)
type WorkflowTrigger = (typeof workflowTriggers)['value'][number]
const editingTrigger = ref<WorkflowTrigger | null>(null)
const presetTrigger = ref<{ source: 'security', projectIds: number[] } | null>(null)

// Set on opening, never cleared on closing: the modal still shows them while it fades out.
function openTriggerModal({ trigger, preset }: { trigger?: WorkflowTrigger, preset?: { source: 'security', projectIds: number[] } } = {}) {
  editingTrigger.value = trigger ?? null
  presetTrigger.value = preset ?? null
  triggerModalOpen.value = true
}

// Coming from a project's Automate button: its security trigger opens with the project added.
watch([saved, allTriggers, triggersStatus], () => {
  const projectId = Number(route.query.project)
  // allTriggers defaults to [] until the fetch lands, which would hide the existing trigger and create a second one.
  if (route.query.trigger !== 'security' || !projectId || !saved.value || triggersStatus.value !== 'success') return
  const existing = workflowTriggers.value.find(t => t.source === 'security')
  openTriggerModal(existing
    ? { trigger: { ...existing, projectIds: [...new Set([...existing.projectIds, projectId])] } }
    : { preset: { source: 'security', projectIds: [projectId] } })
  void navigateTo({ query: { ...route.query, trigger: undefined, project: undefined } }, { replace: true })
}, { immediate: true })

async function toggleTrigger(t: { id: number, active: boolean }) {
  try {
    await $fetch(`/api/triggers/${t.id}`, { method: 'PATCH', body: { active: !t.active } })
    await invalidate(liveTopics.triggers)
  }
  catch (e) {
    toastError('Failed to update trigger', e)
  }
}

// Rows without a Run button keep its slot, so badges and toggles line up across rows.
const hasManualTrigger = computed(() => workflowTriggers.value.some(t => t.source === 'manual'))
const firingTriggerId = ref<number | null>(null)
async function fireTrigger(t: { id: number }) {
  firingTriggerId.value = t.id
  try {
    const { runIds } = await $fetch<{ runIds: number[] }>(`/api/triggers/${t.id}/fire`, { method: 'POST' })
    toast.add({ title: runIds.length === 1 ? 'Run started' : `${runIds.length} runs started`, color: 'success' })
  }
  catch (e) {
    toastError('Failed to start runs', e)
  }
  finally {
    firingTriggerId.value = null
  }
}

async function removeTrigger(t: { id: number }) {
  try {
    await $fetch(`/api/triggers/${t.id}`, { method: 'DELETE' })
    await invalidate(liveTopics.triggers)
    toast.add({ title: 'Trigger deleted', color: 'success' })
  }
  catch (e) {
    toastError('Failed to delete trigger', e)
  }
}

const togglingEnabled = ref(false)
async function toggleEnabled() {
  if (!saved.value || togglingEnabled.value) return
  const turningOn = !saved.value.enabled
  togglingEnabled.value = true
  try {
    if (turningOn) await draftSave.flush()
    await $fetch(`/api/workflows/${id.value}`, {
      method: 'PATCH',
      body: { enabled: turningOn },
    })
    await invalidate(liveTopics.workflows)
  }
  catch (e) {
    toastError('Failed to update workflow', e)
  }
  finally {
    togglingEnabled.value = false
  }
}

const confirmDelete = ref(false)

const menuItems = computed(() => [
  [{
    label: saved.value?.enabled ? 'Pause triggers' : 'Enable triggers',
    icon: saved.value?.enabled ? 'i-lucide-pause' : 'i-lucide-zap',
    disabled: togglingEnabled.value,
    onSelect: () => { void toggleEnabled() },
  }],
  [
    ...(['yaml', 'json'] as const).map(format => ({
      label: `Export ${format.toUpperCase()}`,
      icon: 'i-lucide-file-down',
      disabled: !valid.value,
      onSelect: async () => {
        const flushed = await Promise.all([draftSave.flush(), metaSave.flush()])
        if (flushed.every(Boolean) && saved.value && valid.value) window.location.assign(`/api/workflows/${saved.value.id}/export?format=${format}`)
      },
    })),
    ...(hasIncompleteEdits.value
      ? [{
          label: 'Discard incomplete edits',
          icon: 'i-lucide-undo-2',
          color: 'error' as const,
          onSelect: () => { void discardDraft() },
        }]
      : []),
    {
      label: 'Delete workflow',
      icon: 'i-lucide-trash-2',
      color: 'error' as const,
      onSelect: () => { confirmDelete.value = true },
    },
  ],
])

function addStep(type: WorkflowStep['type'], list: WorkflowStep[] = steps.value) {
  list.push(makeStep(type, steps.value))
  openSteps.value.add(list.at(-1)!)
}

const { startLibDrag, overList, overAt, performDrop, endDrag }
  = useWorkflowDnd(steps, openSteps, editable)

interface DraftIssue extends StepIssue { target?: WorkflowStep, pristine: boolean, text: string }
const draftIssues = computed<DraftIssue[]>(() => openIssues(steps.value, checked.value).map((issue) => {
  const { step, message } = issue
  if (!step) return { ...issue, pristine: !steps.value.length, text: message }
  const i = steps.value.findIndex(s => flattenSteps([s]).includes(step))
  const target = steps.value[i]!
  const where = step === target ? '' : ` › ${workflowStepMeta(step).label}`
  return { ...issue, target, pristine: stepPristine(step), text: `Step ${i + 1} · ${workflowStepMeta(target).label}${where}: ${message}` }
}))
const valid = computed(() => !draftIssues.value.length)
const flaggedIssues = computed(() => draftIssues.value.filter(i => submitted.value || !i.pristine))

watch(valid, (ok) => {
  if (ok) submitted.value = false
})

const issuesOpen = ref(false)
function jumpToIssue(issue: DraftIssue) {
  issuesOpen.value = false
  if (issue.target) revealStep(issue.target)
}

async function discardDraft() {
  try {
    await draftSave.flush()
    await $fetch(`/api/workflows/${id.value}/discard`, { method: 'POST' })
    await invalidate(liveTopics.workflows)
    loadSteps()
  }
  catch (e) {
    toastError('Failed to discard draft', e)
  }
}

function onKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void draftSave.flush()
    void metaSave.flush()
  }
}
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (saveState.value === 'saving') e.preventDefault()
}
onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
})

const removing = ref(false)
async function removeWorkflow() {
  if (!saved.value) return
  removing.value = true
  try {
    const res = await $fetch<{ deletedTriggers: number }>(`/api/workflows/${id.value}`, { method: 'DELETE' })
    await invalidate(liveTopics.workflows)
    toast.add({
      title: 'Workflow deleted',
      description: res.deletedTriggers ? `${res.deletedTriggers} trigger(s) removed with it` : undefined,
      color: 'success',
    })
    await navigateTo('/workflows')
  }
  catch (e) {
    toastError('Failed to delete', e)
  }
  finally {
    removing.value = false
  }
}

type Mode = 'draft' | 'edit' | 'running' | 'success' | 'failed'
const mode = computed<Mode>(() => {
  const run = activeRun.value
  if (run) {
    if (run.status === 'success') return 'success'
    if (run.status === 'failed') return 'failed'
    return 'running'
  }
  if (!steps.value.length) return 'draft'
  return 'edit'
})

const statusMap = computed(() => buildStatusMap(steps.value, activeRun.value, activeRunSteps.value))

const testTimeline = computed(() => runLogTimeline(activeRunSteps.value, activeRun.value))
const testLogRuns = computed(() => activeRun.value
  ? [{
      id: activeRun.value.id,
      label: meta.name,
      log: activeRunLog.value,
      rows: testTimeline.value,
      retryStarts: activeRun.value.retryLogStarts,
      live: mode.value === 'running',
      status: activeRun.value.status,
      startedAt: activeRun.value.startedAt,
      finishedAt: activeRun.value.finishedAt,
    }]
  : [])

const statusOf = (step: WorkflowStep | undefined): StepStatus | undefined =>
  step ? statusMap.value.get(step.id ?? '')?.status : undefined

const startedSteps = computed(() => Math.max(1, steps.value.filter((s) => {
  const status = statusOf(s)
  return status === 'done' || status === 'running' || status === 'error'
}).length))

// A runner crash can leave the dying step's row on 'running', so that counts
// as the stopper too. Null when the run failed before its first step row.
const failedStep = computed(() => {
  if (mode.value !== 'failed') return null
  const i = steps.value.findIndex((s) => {
    const status = statusOf(s)
    return status === 'error' || status === 'running'
  })
  if (i === -1) return null
  return { n: i + 1, label: workflowStepMeta(steps.value[i]!).label, skipped: steps.value.length - i - 1 }
})

function backToEditing() {
  const failed = failedStep.value ? steps.value[failedStep.value.n - 1] : undefined
  detach()
  if (failed) revealStep(failed)
}

provide(RAIL_CTX, {
  editable,
  openSteps,
  toggleStep,
  addStep,
  root: steps,
  statuses: statusMap,
  issues: flaggedIssues,
})

const pr = computed(() => {
  const m = activeRunLog.value.match(/Opened PR #(\d+): (\S+)/)
  return m ? { number: m[1], url: m[2] } : null
})
</script>

<template>
  <div>
    <KPageHeader
      v-if="!notFound"
      icon="i-lucide-workflow"
      icon-color="var(--text-primary)"
    >
      <input
        v-if="editable"
        v-model="meta.name"
        placeholder="Workflow name"
        spellcheck="false"
        aria-label="Workflow name"
        class="min-w-0 flex-1 bg-transparent text-lg font-semibold leading-tight tracking-tight text-highlighted outline-none placeholder:text-dimmed sm:text-xl"
      >
      <h1
        v-else
        class="min-w-0 flex-1 truncate text-lg font-semibold leading-tight tracking-tight text-highlighted sm:text-xl"
      >
        {{ meta.name }}
      </h1>

      <template
        v-if="editable || meta.description"
        #sub
      >
        <input
          v-if="editable"
          v-model="meta.description"
          placeholder="Short description (optional)"
          aria-label="Workflow description"
          class="w-full text-ellipsis bg-transparent text-sm text-muted outline-none placeholder:text-dimmed"
        >
        <p
          v-else
          class="truncate text-sm text-muted"
        >
          {{ meta.description }}
        </p>
      </template>

      <template #actions>
        <template v-if="mode === 'running'">
          <UButton
            size="lg"
            color="error"
            label="Cancel run"
            :loading="cancelling"
            @click="cancel"
          />
          <UButton
            size="lg"
            color="primary"
            label="Run in background"
            @click="detach"
          />
        </template>
        <template v-else-if="mode === 'success'">
          <UButton
            v-if="pr"
            size="lg"
            color="neutral"
            variant="subtle"
            label="View PR"
            :to="pr.url"
            target="_blank"
          />
          <UButton
            size="lg"
            color="primary"
            label="Close"
            @click="detach"
          />
        </template>
        <template v-else-if="mode === 'failed'">
          <UTooltip text="Edit the step that failed">
            <UButton
              size="lg"
              color="neutral"
              variant="subtle"
              label="Fix failed step"
              @click="backToEditing"
            />
          </UTooltip>
          <UTooltip text="Continue from the failed step, without your edits">
            <UButton
              size="lg"
              color="neutral"
              variant="subtle"
              label="Resume run"
              :loading="retrying"
              @click="retry"
            />
          </UTooltip>
          <UTooltip text="Start a new test with your edits">
            <UButton
              size="lg"
              color="primary"
              label="Test again"
              :loading="starting"
              @click="retest"
            />
          </UTooltip>
        </template>
        <template v-else>
          <span
            v-if="saveState === 'saving'"
            class="tabular-nums flex items-center gap-1.5 text-xs text-dimmed"
          >
            <KSpinner
              class="size-3.5"
            /> Saving…
          </span>
          <UTooltip
            v-else-if="saveState === 'error'"
            :text="saveErrorText"
          >
            <span class="tabular-nums flex items-center gap-1.5 text-xs text-error">
              <UIcon
                name="i-lucide-circle-x"
                class="size-3.5"
              /> Not saved
            </span>
          </UTooltip>
          <!-- onCloseAutoFocus prevented: refocusing the chip scrolls the header
               back into view and cancels the jump-to-step scroll. -->
          <UPopover
            v-if="draftIssues.length && steps.length"
            v-model:open="issuesOpen"
            :content="{ align: 'end', onCloseAutoFocus: (e: Event) => e.preventDefault() }"
          >
            <button
              type="button"
              class="tabular-nums flex cursor-pointer items-center gap-1.5 text-xs"
              :class="flaggedIssues.length ? 'text-(--status-orange)' : 'text-dimmed'"
            >
              <UIcon
                :name="flaggedIssues.length ? 'i-lucide-circle-alert' : 'i-lucide-circle-dashed'"
                class="size-3.5"
              /> {{ flaggedIssues.length ? `${flaggedIssues.length} ${flaggedIssues.length === 1 ? 'Issue' : 'Issues'}` : 'Incomplete' }}
            </button>
            <template #content>
              <div class="w-80 p-1.5">
                <p class="px-2 pb-1 pt-1.5 text-sm text-muted">
                  {{ flaggedIssues.length ? 'Fix these to run:' : 'Left to fill in before this runs:' }}
                </p>
                <button
                  v-for="(issue, i) in draftIssues"
                  :key="i"
                  type="button"
                  class="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors enabled:cursor-pointer enabled:hover:bg-hover"
                  :disabled="!issue.target"
                  @click="jumpToIssue(issue)"
                >
                  <UIcon
                    :name="issue.pristine && !submitted ? 'i-lucide-circle-dashed' : 'i-lucide-circle-alert'"
                    class="mt-0.5 size-3.5 flex-none"
                    :class="issue.pristine && !submitted ? 'text-dimmed' : 'text-(--status-orange)'"
                  />
                  <span class="min-w-0">{{ issue.text }}</span>
                </button>
              </div>
            </template>
          </UPopover>
          <UPopover
            v-model:open="runPickerOpen"
            :content="{ side: 'bottom', align: 'end' }"
          >
            <UTooltip
              :text="!steps.length ? 'Add a step first' : !projects?.length ? 'Connect a project first' : ''"
              :disabled="!!steps.length && !!projects?.length"
            >
              <UButton
                size="lg"
                color="primary"
                label="Run workflow"
                class="max-sm:flex-1 max-sm:justify-center"
                :disabled="!steps.length || starting || !projects?.length"
              />
            </UTooltip>
            <template #content>
              <div class="flex w-72 flex-col gap-4 p-3">
                <UFormField label="Project">
                  <USelectMenu
                    v-model="project"
                    :items="projects ?? []"
                    placeholder="Select a project…"
                    icon="i-lucide-folder-git-2"
                    class="w-full"
                  />
                </UFormField>

                <template v-if="project">
                  <UFormField label="Branch">
                    <USelectMenu
                      v-model="testBranch"
                      :items="testBranchItems"
                      icon="i-lucide-git-branch"
                      :search-input="{ placeholder: 'Filter branches…' }"
                      class="w-full"
                    />
                  </UFormField>

                  <button
                    type="button"
                    :aria-expanded="mockOpen"
                    class="group flex w-full cursor-pointer items-center gap-1.5"
                    @click="mockOpen = !mockOpen"
                  >
                    <UIcon
                      name="i-lucide-chevron-right"
                      class="size-3.5 text-dimmed transition-transform"
                      :class="mockOpen && 'rotate-90'"
                    />
                    <span class="k-label">Trigger event (mock)</span>
                  </button>
                  <div
                    v-if="mockOpen"
                    class="space-y-2"
                  >
                    <template
                      v-for="v in TRIGGER_VARS"
                      :key="v.path"
                    >
                      <KCodeInput
                        v-model="mockInputs[varPathParts(v.path)[1]]"
                        :rows="v.path === 'inputs.body' ? 2 : undefined"
                        :placeholder="v.path"
                        :aria-label="v.path"
                        size="sm"
                        class="w-full"
                      />
                    </template>
                    <p class="text-sm text-muted">
                      Empty fields render as empty strings, exactly like a
                      trigger that didn't send them.
                    </p>
                  </div>
                </template>

                <UButton
                  size="lg"
                  class="w-full justify-center"
                  color="primary"
                  label="Run workflow"
                  :loading="starting"
                  :disabled="!project"
                  @click="start"
                />
              </div>
            </template>
          </UPopover>
          <UDropdownMenu
            v-if="saved"
            :items="menuItems"
            :content="{ align: 'end' }"
          >
            <KIconButton
              size="lg"
              variant="subtle"
              icon="i-lucide-ellipsis-vertical"
              label="More actions"
            />
          </UDropdownMenu>
        </template>
      </template>
    </KPageHeader>

    <KEmptyState
      v-if="notFound"
      icon="i-lucide-workflow"
      class="k-card"
      action-label="Back to workflows"
      action-to="/workflows"
    >
      Workflow not found.
    </KEmptyState>

    <template v-else>
      <!-- Sidebar sizing matches projects/[id]/index.vue, keep them in sync. -->
      <div class="grid grid-cols-1 items-start gap-4.5 lg:not-pointer-coarse:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]">
        <div class="min-w-0">
          <div
            v-if="mode === 'running'"
            class="k-card mb-4.5 overflow-hidden"
          >
            <KAlertBanner
              icon="i-lucide-play"
              tone="neutral"
              title="Test run in the real project"
              class="rounded-none border-0"
            >
              Step {{ startedSteps }} of {{ steps.length }} is running.
            </KAlertBanner>
            <div class="h-0.5 bg-accented">
              <div
                class="h-full bg-(--status-orange)"
                :style="{ width: `${(startedSteps / steps.length) * 100}%` }"
              />
            </div>
          </div>
          <KAlertBanner
            v-else-if="mode === 'success'"
            icon="i-lucide-check"
            tone="success"
            title="Test succeeded"
            class="mb-4.5"
          >
            All {{ steps.length }} steps passed in {{ runDuration(activeRun!.startedAt, activeRun!.finishedAt, now) }}.<template v-if="pr">
              Pull request #{{ pr.number }} was created.
            </template>
          </KAlertBanner>
          <KAlertBanner
            v-else-if="mode === 'failed' && failedStep"
            icon="i-lucide-flask-conical"
            :title="`Test failed at step ${failedStep.n}, &quot;${failedStep.label}&quot;`"
            class="mb-4.5"
          >
            <template
              v-if="failedStep.skipped"
              #default
            >
              The {{ failedStep.skipped === 1 ? 'following step was' : `following ${failedStep.skipped} steps were` }} skipped.
            </template>
          </KAlertBanner>
          <KAlertBanner
            v-else-if="mode === 'failed'"
            icon="i-lucide-flask-conical"
            title="Test failed before its first step"
            class="mb-4.5"
          >
            The log below has the details.
          </KAlertBanner>
          <div
            class="min-w-0"
            @dragover="overList(steps, 1, $event)"
            @drop.prevent="performDrop()"
          >
            <div class="mb-3 flex gap-3.5">
              <div class="flex w-7.5 flex-none flex-col items-center">
                <span class="grid size-7.5 flex-none place-items-center rounded-full bg-(--status-amber-bg)">
                  <UIcon
                    name="i-lucide-zap"
                    class="size-4 text-(--status-amber)"
                  />
                </span>
                <span class="my-1 w-0.5 flex-1 rounded-sm bg-(--border-default)" />
              </div>

              <div
                v-if="workflowTriggers.length"
                class="@container min-w-0 flex-1 overflow-hidden rounded-lg border border-default bg-default"
              >
                <div
                  v-if="saved && !saved.enabled"
                  class="flex items-center justify-between gap-3 bg-(--status-orange-bg) px-4 py-2 text-sm"
                >
                  <span class="tabular-nums text-(--status-orange)">Paused: triggers won’t fire</span>
                  <KToggle
                    :active="false"
                    :disabled="togglingEnabled"
                    aria-label="Enable triggers"
                    @toggle="toggleEnabled"
                  />
                </div>

                <div
                  v-for="t in workflowTriggers"
                  :key="t.id"
                  class="flex flex-wrap items-start gap-3 border-b border-muted px-4 py-3.5 transition-[opacity,background-color] @3xl:flex-nowrap"
                  :class="editable && 'hover:bg-elevated'"
                  :style="{ opacity: (t.active && saved?.enabled) ? 1 : 0.55 }"
                >
                  <button
                    type="button"
                    class="group flex min-w-0 flex-1 items-start gap-3 text-left enabled:cursor-pointer"
                    aria-label="Edit trigger"
                    :disabled="!editable"
                    @click="openTriggerModal({ trigger: t })"
                  >
                    <KStepIcon
                      :icon="triggerMeta(t).icon"
                      :color="triggerMeta(t).color"
                      :size="32"
                      :radius="8"
                    />
                    <span class="min-w-0 flex-1">
                      <span class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span class="text-sm font-medium text-highlighted">
                          {{ triggerMeta(t).label }} {{ t.kind }}
                        </span>
                      </span>
                      <span
                        v-if="t.source === 'schedule' || t.source === 'manual'"
                        class="block text-sm text-muted"
                      >{{ t.event }}</span>
                      <span
                        v-else
                        class="flex flex-col gap-1 text-sm text-muted"
                      >
                        <span class="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span>on</span>
                          <KTriggerSegments :segments="t.on" />
                        </span>
                        <span
                          v-if="t.scope"
                          class="flex flex-wrap items-center gap-x-1.5 gap-y-1"
                        >
                          <span>while in</span>
                          <KTriggerSegments :segments="t.scope" />
                        </span>
                        <span
                          v-if="t.conditions.length"
                          class="flex flex-wrap items-center gap-x-1.5 gap-y-1"
                        >
                          <span>if</span>
                          <template
                            v-for="(segments, ci) in t.conditions"
                            :key="ci"
                          >
                            <span v-if="ci > 0">and</span>
                            <KTriggerSegments :segments="segments" />
                          </template>
                        </span>
                      </span>
                      <span
                        v-if="t.branch"
                        class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted"
                      >
                        <span>from</span>
                        <KTriggerSegments :segments="[{ kind: 'value', text: t.branch }]" />
                      </span>
                    </span>
                  </button>
                  <div class="flex flex-none flex-wrap gap-1.5 @max-3xl:order-last @max-3xl:w-full @max-3xl:pl-11 @3xl:max-w-1/2 @3xl:justify-end @3xl:pt-1.5">
                    <KStatusBadge
                      v-for="name in projectChips(t.projects)"
                      :key="name"
                      tone="neutral"
                      :label="name"
                      class="whitespace-nowrap"
                    />
                    <KStatusBadge
                      v-if="!t.projects.length"
                      tone="orange"
                      label="No projects"
                      class="whitespace-nowrap"
                    />
                  </div>
                  <div class="flex h-8 items-center gap-1">
                    <div
                      v-if="hasManualTrigger"
                      class="mr-2 flex min-w-10 justify-end"
                      :class="t.source !== 'manual' && '@max-3xl:hidden'"
                    >
                      <UButton
                        v-if="t.source === 'manual'"
                        color="neutral"
                        variant="subtle"
                        size="xs"
                        label="Run"
                        :loading="firingTriggerId === t.id"
                        :disabled="!t.active || !saved?.enabled || !saved?.publishedAt || !t.projects.length"
                        @click="fireTrigger(t)"
                      />
                    </div>
                    <KToggle
                      :active="t.active"
                      :disabled="!editable"
                      :aria-label="t.active ? 'Pause trigger' : 'Activate trigger'"
                      @toggle="toggleTrigger(t)"
                    />
                    <UDropdownMenu
                      :items="[{ label: 'Delete', icon: 'i-lucide-trash-2', color: 'error', onSelect: () => removeTrigger(t) }]"
                      :content="{ align: 'end' }"
                    >
                      <KIconButton
                        size="xs"
                        icon="i-lucide-ellipsis-vertical"
                        label="Trigger actions"
                        :disabled="!editable"
                      />
                    </UDropdownMenu>
                  </div>
                </div>
                <WorkflowAddButton
                  v-if="editable"
                  label="Add trigger"
                  variant="row"
                  class="hover:bg-elevated"
                  @click="openTriggerModal()"
                />
              </div>
              <WorkflowAddButton
                v-else-if="editable"
                label="Add trigger"
                variant="trigger"
                @click="openTriggerModal()"
              />
            </div>

            <div
              v-if="editable && !steps.length"
              class="flex gap-3.5"
            >
              <div class="flex w-7.5 flex-none flex-col items-center">
                <span class="grid size-7.5 flex-none place-items-center rounded-full border border-accented bg-default text-xs font-semibold text-muted">
                  <UIcon
                    name="i-lucide-plus"
                    class="size-4"
                  />
                </span>
              </div>
              <WorkflowAddStep
                :list="steps"
                :depth="1"
              />
            </div>

            <WorkflowStepList
              v-else
              :steps="steps"
              :depth="1"
              :vars-base="baseVarGroups()"
            />

            <div
              v-if="editable && steps.length"
              class="flex flex-col"
              @dragover="overAt(steps, 1, steps.length, $event)"
            >
              <div class="flex gap-3.5">
                <div class="w-7.5 flex-none" />
                <WorkflowAddStep
                  :list="steps"
                  :depth="1"
                />
              </div>
            </div>

            <div
              v-if="activeRun"
              class="ml-11 mt-1"
            >
              <KPanel
                v-if="mode === 'running'"
                title="Live log"
                icon="i-lucide-terminal"
                accent="var(--status-orange)"
                :pad="0"
              >
                <template #action>
                  <span class="tabular-nums text-xs text-dimmed">run #{{ activeRun.id }}</span>
                </template>
                <KRunLog
                  :runs="testLogRuns"
                />
              </KPanel>

              <KPanel
                v-else-if="mode === 'success'"
                title="Run result"
                icon="i-lucide-check"
                accent="var(--primary)"
                :pad="0"
              >
                <div class="flex flex-col gap-3.5 p-5">
                  <a
                    v-if="pr"
                    :href="pr.url"
                    target="_blank"
                    class="flex items-center gap-3 rounded-md bg-(--primary-bg) p-3 text-primary"
                  >
                    <KStepIcon
                      icon="i-lucide-git-pull-request"
                      color="var(--primary)"
                      :size="30"
                      :radius="7"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="text-sm font-medium">
                        Pull Request #{{ pr.number }}
                      </div>
                      <span class="text-xs">view on GitHub</span>
                    </div>
                    <UIcon
                      name="i-lucide-external-link"
                      class="size-4"
                    />
                  </a>
                  <div class="flex items-center gap-6">
                    <span class="tabular-nums text-xs text-dimmed">Steps <span class="text-primary">{{ steps.length }} / {{ steps.length }}</span></span>
                    <span class="tabular-nums text-xs text-dimmed">Runtime <span class="text-default">{{ runDuration(activeRun.startedAt, activeRun.finishedAt, now) }}</span></span>
                  </div>
                </div>
                <div class="border-t border-muted">
                  <KRunLog
                    :runs="testLogRuns"
                  />
                </div>
              </KPanel>

              <KPanel
                v-else
                title="Error details"
                icon="i-lucide-flask-conical"
                accent="var(--status-error)"
                :pad="0"
              >
                <div class="flex items-center justify-between p-5">
                  <span class="tabular-nums text-xs text-dimmed">Failed at step</span>
                  <span class="tabular-nums text-xs text-error">{{ failedStep ? `${failedStep.n} of ${steps.length}` : 'before step 1' }}</span>
                </div>
                <div class="border-t border-muted">
                  <KRunLog
                    :runs="testLogRuns"
                  />
                </div>
              </KPanel>
            </div>
          </div>
        </div>

        <div class="pointer-coarse:hidden lg:sticky lg:top-5">
          <WorkflowStepLibrary
            :editable="editable"
            @add="addStep"
            @drag="startLibDrag"
            @dragend="endDrag"
          />
        </div>
      </div>
    </template>

    <KTriggerCreateModal
      v-model:open="triggerModalOpen"
      :preset-workflow-id="saved?.id"
      :preset-source="presetTrigger?.source"
      :preset-project-ids="presetTrigger?.projectIds"
      :trigger="editingTrigger"
      @created="invalidate(liveTopics.triggers)"
    />

    <KConfirmModal
      v-model:open="confirmDelete"
      title="Delete workflow"
      description="This cannot be undone."
      :detail="`Deletes ${meta.name || saved?.name} along with its configured triggers.`"
      confirm-label="Delete"
      :loading="removing"
      @confirm="removeWorkflow"
    />
  </div>
</template>
