import { liveTopics } from '#shared/utils/live-topics'
import { sessionWorkspacePath } from '#shared/utils/routes'
import { useToastError } from '~/composables/useToastError'
import { invalidate } from '~/composables/useLiveTopics'
import { ref } from 'vue'
import { $fetch, navigateTo, useNuxtApp, useRouter } from '#imports'

export function useStartRun(projectId: number, onOpened?: () => void) {
  const toastError = useToastError()
  const nuxtApp = useNuxtApp()
  const router = useRouter()
  // Stays on after a start: the page or modal that shows it is on its way out.
  const starting = ref(false)

  // navigateTo is done while the old page is still on screen, until the new one has its data.
  async function openSession(sessionId: number) {
    const to = router.resolve(sessionWorkspacePath(projectId, sessionId))
    const shown = to.path === router.currentRoute.value.path
      ? undefined
      : new Promise<void>(resolve => nuxtApp.hooks.hookOnce('page:finish', () => resolve()))
    await navigateTo(to)
    await shown
  }

  async function launch(request: () => Promise<{ sessionId: number }>, failure: string) {
    starting.value = true
    try {
      const { sessionId } = await request()
      await invalidate(liveTopics.runs)
      await openSession(sessionId)
      onOpened?.()
    }
    catch (e) {
      toastError(failure, e)
      starting.value = false
    }
  }

  function start(workflowId: number, branch: string, base?: string) {
    return launch(() => $fetch('/api/runs', {
      method: 'POST',
      body: { projectId, workflowId, branch, base },
    }), 'Failed to start run')
  }

  function startSession(branch: string, preview: boolean) {
    return launch(() => $fetch(`/api/projects/${projectId}/sessions`, {
      method: 'POST',
      body: { branch, preview },
    }), 'Failed to start session')
  }

  return { starting, start, startSession }
}
