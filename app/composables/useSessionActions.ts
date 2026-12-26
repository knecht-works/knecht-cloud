import { computed, shallowRef, watch, type Ref } from 'vue'
import { $fetch } from '#imports'
import { liveTopics } from '#shared/utils/live-topics'
import { isActiveStatus } from '#shared/utils/run'
import type { EnvTransition, SessionAction } from '#shared/utils/session'
import { invalidate } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import { sessionRun, type SessionDetail } from '~/utils/session'

// The actions that are one request. The terminal, the IDE and the database copy open something of their own.
export type SessionRequestAction = Exclude<SessionAction, 'terminal' | 'ide' | 'replaceDbBase' | 'followup'>

interface ActionRequest {
  path: (s: SessionDetail) => string
  error: string
  // Answers only once the environment got there, so the view shows it on the way from the click on.
  transition?: EnvTransition
}

const REQUESTS: Record<SessionRequestAction, ActionRequest> = {
  cancelRun: { path: s => `/api/runs/${s.currentRunId}/cancel`, error: 'Cancel failed' },
  runAgain: { path: s => `/api/runs/${s.currentRunId}/again`, error: 'Failed to start run' },
  retry: { path: s => `/api/runs/${s.currentRunId}/retry`, error: 'Retry failed' },
  cancel: { path: s => `/api/sessions/${s.id}/cancel-env`, error: 'Cancel failed' },
  startPreview: { path: s => `/api/sessions/${s.id}/preview`, error: 'Failed to start the preview' },
  start: { path: s => `/api/sessions/${s.id}/start`, error: 'Could not start the environment', transition: 'rebooting' },
  stop: { path: s => `/api/sessions/${s.id}/stop`, error: 'Stop failed', transition: 'stopping' },
  archive: { path: s => `/api/sessions/${s.id}/archive`, error: 'Archive failed', transition: 'archiving' },
}

// `shown` is the session as the page shows it: what the server said last, with a click it has not answered yet laid over it.
export function useSessionActions(session: Ref<SessionDetail | undefined>) {
  const toastError = useToastError()
  const clicked = shallowRef<ActionRequest | null>(null)

  const shown = computed<SessionDetail | undefined>(() => {
    const transition = clicked.value?.transition
    if (!session.value || !transition) return session.value
    return { ...session.value, envTransition: session.value.envTransition ?? transition, actions: [], primaryAction: null }
  })

  const answered = computed(() => !!session.value && (isActiveStatus(sessionRun(session.value).status) || !!session.value.envTransition))
  watch(answered, (yes) => {
    if (yes && clicked.value?.transition) clicked.value = null
  })

  async function act(action: SessionRequestAction) {
    const target = session.value
    if (!target || clicked.value) return
    // A copy, so that a slow request never clears a later click on the same action.
    const click = clicked.value = { ...REQUESTS[action] }
    try {
      await $fetch(click.path(target), { method: 'POST' })
    }
    catch (e) {
      toastError(click.error, e)
    }
    finally {
      // Not before the new state is here: a button of the old one would take another click that can only be refused.
      await invalidate(liveTopics.session(target.id))
      if (clicked.value === click) clicked.value = null
    }
  }

  return { shown, acting: computed(() => !!clicked.value), act }
}
