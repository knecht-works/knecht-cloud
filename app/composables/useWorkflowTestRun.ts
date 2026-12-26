import type { RunStatus } from '~/utils/dashboard'
import { liveTopics } from '#shared/utils/live-topics'
import { useToastError } from '~/composables/useToastError'
import { ref, watch, reactive } from 'vue'
import { useRunLog } from '~/composables/useRunLog'
import { useBranchPicker } from '~/composables/useBranchPicker'
import { $fetch } from '#imports'
import { onLiveTopics } from '~/composables/useLiveTopics'
import { isActiveStatus } from '#shared/utils/run'

export interface TestRunRow {
  id: number
  sessionId: number
  status: RunStatus
  retryLogStarts: number[]
  startedAt: string | number | null
  finishedAt: string | number | null
}

export interface TestRunStepRow {
  id: number
  stepIndex: number
  stepId: string
  type: string
  origin: 'workflow' | 'followup'
  params: Record<string, unknown> | null
  status: 'running' | 'success' | 'failed' | 'cancelled'
  error: string | null
  attempt: number
  parentStepId: string | null
  iteration: number | null
  logStart: number | null
  replacedByRetry: boolean
  startedAt: string | number | null
  finishedAt: string | number | null
}

interface TestProject {
  id: number
  defaultBranch: string
}

export function useWorkflowTestRun<P extends TestProject>(
  workflowId: () => number | undefined,
  opts?: { beforeStart?: () => Promise<unknown>, onStarted?: () => void },
) {
  const toastError = useToastError()

  const open = ref(false)
  const project = ref<P>()
  const starting = ref(false)
  const activeRun = ref<TestRunRow | null>(null)
  const activeRunSteps = ref<TestRunStepRow[]>([])
  const activeRunLog = useRunLog(() => activeRun.value?.id)

  const testBranch = ref<string>()
  watch(project, p => testBranch.value = p?.defaultBranch ?? 'main')
  const { items: testBranchItems } = useBranchPicker(
    () => project.value ? `/api/projects/${project.value.id}/branches` : null,
    () => project.value?.defaultBranch,
  )

  const mockInputs = reactive<Record<string, string>>({})
  const filledInputs = () => {
    const filled = Object.fromEntries(Object.entries(mockInputs).filter(([, v]) => v.trim()))
    return Object.keys(filled).length ? filled : undefined
  }

  const mockKey = () => `knecht.test-inputs.${workflowId()}`
  function restoreInputs() {
    for (const key of Object.keys(mockInputs)) mockInputs[key] = ''
    if (!workflowId()) return
    try {
      Object.assign(mockInputs, JSON.parse(localStorage.getItem(mockKey()) ?? '{}'))
    }
    catch {
      // Storage blocked or stale: the fields start empty.
    }
  }
  function rememberInputs() {
    try {
      const filled = filledInputs()
      if (filled) localStorage.setItem(mockKey(), JSON.stringify(filled))
      else localStorage.removeItem(mockKey())
    }
    catch {
      // Storage blocked: the inputs last for this view only.
    }
  }

  async function startRun(id: number, projectId: number, base: string | undefined) {
    await opts?.beforeStart?.()
    rememberInputs()
    activeRun.value = await $fetch<TestRunRow>('/api/runs', {
      method: 'POST',
      body: { projectId, workflowId: id, base, inputs: filledInputs() },
    })
    activeRunSteps.value = []
  }

  async function start() {
    const id = workflowId()
    if (!project.value || !id) return
    starting.value = true
    try {
      await startRun(id, project.value.id, testBranch.value)
      open.value = false
      opts?.onStarted?.()
    }
    catch (e) {
      toastError('Failed to start test', e)
    }
    finally {
      starting.value = false
    }
  }

  onLiveTopics(
    () => activeRun.value ? [liveTopics.session(activeRun.value.sessionId)] : [],
    async () => {
      if (!activeRun.value) return
      const id = activeRun.value.id
      ;[activeRun.value, activeRunSteps.value] = await Promise.all([
        $fetch<TestRunRow>(`/api/runs/${id}`),
        $fetch<TestRunStepRow[]>(`/api/runs/${id}/steps`),
      ])
    },
  )

  async function reattach() {
    const id = workflowId()
    if (!id) return
    try {
      const runs = await $fetch('/api/runs')
      const live = runs.find(r => r.workflowId === id && isActiveStatus(r.status))
      if (!live || activeRun.value) return
      ;[activeRun.value, activeRunSteps.value] = await Promise.all([
        $fetch<TestRunRow>(`/api/runs/${live.id}`),
        $fetch<TestRunStepRow[]>(`/api/runs/${live.id}/steps`),
      ])
    }
    catch { /* nothing to restore */ }
  }

  watch(workflowId, () => {
    detach()
    reattach()
    if (import.meta.client) restoreInputs()
  }, { immediate: true })

  watch(() => activeRun.value?.status, (status) => {
    if (status === 'cancelled') detach()
  })

  function detach() {
    activeRun.value = null
    activeRunSteps.value = []
  }

  const cancelling = ref(false)
  async function cancel() {
    if (!activeRun.value) return
    cancelling.value = true
    try {
      await $fetch(`/api/runs/${activeRun.value.id}/cancel`, { method: 'POST' })
      detach()
    }
    catch (e) {
      toastError('Failed to cancel', e)
    }
    finally {
      cancelling.value = false
    }
  }

  const retrying = ref(false)
  async function retry() {
    if (!activeRun.value) return
    retrying.value = true
    try {
      activeRun.value = await $fetch<TestRunRow>(`/api/runs/${activeRun.value.id}/retry`, { method: 'POST' })
    }
    catch (e) {
      toastError('Failed to retry', e)
    }
    finally {
      retrying.value = false
    }
  }

  async function retest() {
    const id = workflowId()
    if (!activeRun.value || !id || starting.value) return
    starting.value = true
    try {
      // From the run, not the picker: that is empty after a reload and may show another project.
      const tested = await $fetch<{ projectId: number, baseBranch: string | null }>(`/api/runs/${activeRun.value.id}`)
      await startRun(id, tested.projectId, tested.baseBranch ?? undefined)
    }
    catch (e) {
      toastError('Failed to start test', e)
    }
    finally {
      starting.value = false
    }
  }

  return { open, project, starting, activeRun, activeRunSteps, activeRunLog, testBranch, testBranchItems, mockInputs, start, detach, retest, cancel, cancelling, retry, retrying }
}
