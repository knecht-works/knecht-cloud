import { ref } from 'vue'
import { liveTopics } from '#shared/utils/live-topics'
import { invalidate, useLiveTopics } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import { $fetch, navigateTo, useFetch } from '#imports'

export function useProjectSecurity(id: number) {
  const key = `project-security:${id}`
  useLiveTopics(key, [liveTopics.project(id)])
  return useFetch(`/api/projects/${id}/security`, { key })
}

export function useSecurityFix(id: number) {
  const toastError = useToastError()
  const busy = ref(false)

  async function run(action: () => Promise<void>, error: string) {
    busy.value = true
    try {
      await action()
    }
    catch (e) {
      toastError(error, e)
    }
    finally {
      busy.value = false
    }
  }

  const fixInSession = () => run(async () => {
    const { runId } = await $fetch(`/api/projects/${id}/security/fix`, { method: 'POST' })
    await invalidate(liveTopics.runs)
    await navigateTo({ path: `/projects/${id}/sessions`, query: { run: String(runId) } })
  }, 'Could not start the fix')

  return { busy, fixInSession }
}
