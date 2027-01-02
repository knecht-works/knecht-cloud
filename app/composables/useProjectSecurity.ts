import { ref } from 'vue'
import { liveTopics } from '#shared/utils/live-topics'
import { invalidate, useLiveTopics } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import { useKeptFetch } from '~/composables/useKeptFetch'
import { $fetch, navigateTo } from '#imports'

export function useProjectSecurity(id: number) {
  const key = `project-security:${id}`
  useLiveTopics(key, [liveTopics.project(id), liveTopics.triggers, liveTopics.workflows])
  return useKeptFetch(`/api/projects/${id}/security`, { key })
}

export function useSecurityFix(id: number) {
  const toastError = useToastError()
  // Stays on after a success: every action leaves the page.
  const busy = ref(false)

  async function run(action: () => Promise<void>, error: string) {
    busy.value = true
    try {
      await action()
    }
    catch (e) {
      toastError(error, e)
      busy.value = false
    }
  }

  const fixInSession = () => run(async () => {
    const { runId } = await $fetch(`/api/projects/${id}/security/fix`, { method: 'POST' })
    await invalidate(liveTopics.runs)
    await navigateTo({ path: `/projects/${id}/sessions`, query: { run: String(runId) } })
  }, 'Could not start the fix')

  const runWorkflow = (workflowId: number) => run(async () => {
    const { runId } = await $fetch(`/api/projects/${id}/security/run`, { method: 'POST', body: { workflowId } })
    await invalidate(liveTopics.runs)
    await navigateTo({ path: `/projects/${id}/sessions`, query: { run: String(runId) } })
  }, 'Could not run the workflow')

  // The workflow page opens its security trigger with this project added.
  const joinWorkflow = (workflowId: number) => navigateTo({ path: `/workflows/${workflowId}`, query: { trigger: 'security', project: String(id) } })

  const createWorkflow = () => run(async () => {
    const workflow = await $fetch('/api/workflows/security', { method: 'POST' })
    await joinWorkflow(workflow.id)
  }, 'Could not create the update workflow')

  return { busy, fixInSession, runWorkflow, joinWorkflow, createWorkflow }
}
