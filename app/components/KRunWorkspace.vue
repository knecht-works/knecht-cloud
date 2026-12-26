<script setup lang="ts">
import { cancellable, isActiveStatus, type EnvTransition, type SessionAction } from '#shared/utils/run'
import { liveTopics } from '#shared/utils/live-topics'
import type { SessionRun } from '~/composables/useSessionLogs'
import type { SessionGroup, SessionHeaderRun } from '~/utils/dashboard'
import { useRun } from '~/composables/useRuns'
import { $fetch } from '#imports'
import { computed, ref } from 'vue'
import { runStatusMeta, sessionObjectMeta, sessionStatusMeta } from '~/utils/dashboard'
import { useSessionLogs } from '~/composables/useSessionLogs'
import { invalidate } from '~/composables/useLiveTopics'
import { useToastError } from '~/composables/useToastError'
import KRunHeader from '~/components/KRunHeader.vue'
import KPreviewShareButton from '~/components/KPreviewShareButton.vue'
import KSessionHeader from '~/components/KSessionHeader.vue'
import KRunPreviewSection from '~/components/KRunPreviewSection.vue'
import KRunFollowupChat from '~/components/KRunFollowupChat.vue'
import KRunLog from '~/components/KRunLog.vue'
import KPanel from '~/components/KPanel.vue'
import KRunTerminalModal from '~/components/KRunTerminalModal.vue'
import KSpinner from '~/components/KSpinner.vue'

const props = defineProps<{
  runId: number
  sessionId: number
  sessionRuns: SessionRun[]
  group: SessionGroup<SessionHeaderRun>
}>()

const emit = defineEmits<{
  deleted: []
  started: [runId: number]
  changed: []
}>()

const id = props.runId

const runRequest = useRun(id)
const { data: run } = runRequest

const isLive = computed(() => isActiveStatus(run.value?.status))
const statusMeta = computed(() => runStatusMeta(run.value))

const previewOnline = computed(() =>
  run.value?.envState === 'up' && run.value.previewReady)

// Pull requests opened in an earlier run of the session belong to it as much as the latest run's.
const prs = computed(() => {
  const r = run.value
  if (!r) return []
  const objects = r.objects
    .filter(o => o.kind === 'pull_request' && o.url)
    .map(o => ({ url: o.url!, label: `Pull Request ${sessionObjectMeta(o.integration, o.kind).prefix}${o.key}` }))
  const fallback = r.prUrl ?? r.sessionPrUrl
  return objects.length || !fallback ? objects : [{ url: fallback, label: 'Pull Request' }]
})

const followupActive = ref(false)
const logRuns = useSessionLogs(props.sessionId, () => props.sessionRuns, () => followupActive.value)
const terminalOpen = ref(false)

const toastError = useToastError()
const clicked = ref<EnvTransition | null>(null)
// Once the click has a run going, the run says what is happening.
const pending = computed(() => isLive.value ? null : clicked.value)
const busy = computed(() => run.value?.envTransition ?? pending.value)

// All from this view, which also knows a Stop just clicked: the list arrives at another moment, and the badge would mix two states.
const sessionStatus = computed(() => {
  const r = run.value!
  const [head, ...rest] = props.group.runs
  return sessionStatusMeta([{ ...head!, status: r.status, envState: r.envState, previewReady: r.previewReady, envTransition: busy.value }, ...rest])
})

function refreshWorkspace() {
  return invalidate(liveTopics.run(id))
}

// A click awaiting its answer offers nothing more, like the operation it started.
const actions = computed<SessionAction[]>(() => pending.value ? (cancellable(pending.value) ? ['cancel'] : []) : run.value?.actions ?? [])
const primaryAction = computed(() => pending.value ? null : run.value?.primaryAction ?? null)

const ENV_ACTIONS = {
  start: { transition: 'rebooting', error: 'Could not start the environment' },
  stop: { transition: 'stopping', error: 'Stop failed' },
  archive: { transition: 'archiving', error: 'Archive failed' },
} as const satisfies Partial<Record<SessionAction, { transition: EnvTransition, error: string }>>

async function envAction(action: keyof typeof ENV_ACTIONS) {
  clicked.value = ENV_ACTIONS[action].transition
  try {
    await $fetch(`/api/runs/${id}/${action}`, { method: 'POST' })
    emit('changed')
  }
  catch (e) {
    toastError(ENV_ACTIONS[action].error, e)
  }
  finally {
    // Cleared before the new state is here, the view would fall back to the old one for a moment.
    await refreshWorkspace()
    clicked.value = null
  }
}

const header = computed(() => {
  const r = run.value!
  return {
    runId: r.id,
    sessionId: r.sessionId,
    actions: actions.value,
    primaryAction: primaryAction.value,
    envState: r.envState,
    prs: prs.value,
  }
})
const headerEvents = {
  changed: () => {
    refreshWorkspace()
    emit('changed')
  },
  deleted: () => emit('deleted'),
  started: (runId: number) => emit('started', runId),
  openTerminal: () => { terminalOpen.value = true },
  envAction,
}

// The parent's Suspense keeps the previous session on screen until this one is loaded.
await runRequest
</script>

<template>
  <!-- min-w-0: without it one long log line widens the 1fr grid track and pushes the sidebar off-screen. -->
  <div
    v-if="run"
    class="flex min-w-0 flex-col gap-4.5"
  >
    <KSessionHeader
      :group="group"
      :status="sessionStatus"
    >
      <KRunHeader
        v-bind="header"
        v-on="headerEvents"
      />
    </KSessionHeader>
    <slot name="status" />

    <KRunPreviewSection
      :run-id="run.id"
      :project-id="run.projectId"
      :workflow-id="run.workflowId"
      :session-id="run.sessionId"
      :preview-hosts="run.previewHosts ?? []"
      :has-preview-target="run.hasPreviewTarget"
      :actions="actions"
      :env-state="run.envState"
      :has-env="run.hasEnv || run.previewLost"
      :boot-unfinished="run.bootUnfinished"
      :archive-expires-at="run.archiveExpiresAt"
      :preview-online="!!previewOnline"
      :is-live="isLive"
      :busy="busy"
      @started="(runId) => emit('started', runId)"
      @start-env="envAction('start')"
    >
      <template #actions>
        <KPreviewShareButton :session-id="run.sessionId" />
      </template>
    </KRunPreviewSection>

    <KRunFollowupChat
      v-model:active="followupActive"
      :run-id="run.id"
      :session-id="run.sessionId"
      :project-id="run.projectId"
      :status="run.status"
      :env-state="run.envState"
      :refusal="run.followupRefusal"
      @changed="() => { refreshWorkspace(); emit('changed') }"
    />

    <KPanel
      v-if="logRuns.length"
      title="Log"
      icon="i-lucide-list-checks"
      :pad="0"
    >
      <template #action>
        <span
          class="text-xs"
          :style="{ color: statusMeta.text }"
        >{{ statusMeta.label }}</span>
      </template>
      <KRunLog
        :runs="logRuns"
        resizable
      />
    </KPanel>

    <KRunTerminalModal
      v-model:open="terminalOpen"
      :run-id="run.id"
    />
  </div>
  <div
    v-else
    class="flex items-center justify-center py-16"
  >
    <KSpinner
      class="size-5 text-dimmed"
    />
  </div>
</template>
