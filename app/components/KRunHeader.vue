<script setup lang="ts">
import type { EnvTransition, SessionAction } from '#shared/utils/run'
import { useToastError } from '~/composables/useToastError'
import { computed, ref } from 'vue'
import { useRunServices } from '~/composables/useRuns'
import { useRunRetry } from '~/composables/useRunRetry'
import { $fetch, useToast } from '#imports'
import { errMsg } from '~/utils/dashboard'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KIconButton from '~/components/KIconButton.vue'
import KModal from '~/components/KModal.vue'
import { UButton, UDropdownMenu } from '#components'

const props = defineProps<{
  runId: number
  sessionId: number
  actions: SessionAction[]
  primaryAction: SessionAction | null
  busy: EnvTransition | null
  prs: { url: string, label: string }[]
}>()

const emit = defineEmits<{
  changed: []
  deleted: []
  openTerminal: []
  pending: [transition: EnvTransition | null]
  started: [runId: number]
}>()

const toast = useToast()
const toastError = useToastError()

const can = (action: SessionAction) => props.actions.includes(action)
const tone = (action: SessionAction) => props.primaryAction === action ? 'primary' as const : undefined

const { data: services } = useRunServices(props.runId)
const KNOWN_SERVICES: Record<string, { label: string, icon: string }> = {
  mailpit: { label: 'Mailpit', icon: 'i-lucide-mail' },
  adminer: { label: 'Adminer', icon: 'i-lucide-database' },
  phpmyadmin: { label: 'phpMyAdmin', icon: 'i-lucide-database' },
}
const { retrying, retry } = useRunRetry(props.runId, () => emit('changed'))

const confirmDelete = ref(false)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await $fetch(`/api/sessions/${props.sessionId}`, { method: 'DELETE' })
    emit('deleted')
  }
  catch (e) {
    deleting.value = false
    toastError('Delete failed', e)
  }
}

const confirmDbBase = ref(false)
const replacingDbBase = ref(false)
const dbBaseError = ref('')
function askDbBase() {
  dbBaseError.value = ''
  confirmDbBase.value = true
}
async function replaceDbBase() {
  replacingDbBase.value = true
  dbBaseError.value = ''
  try {
    await $fetch(`/api/sessions/${props.sessionId}/db-base`, { method: 'POST' })
    confirmDbBase.value = false
    toast.add({ title: 'Copying the database', description: 'The project settings show the progress.' })
  }
  catch (e) {
    dbBaseError.value = errMsg(e, 'The database could not be copied.')
  }
  finally {
    replacingDbBase.value = false
  }
}

const cancelling = ref(false)
async function cancel() {
  cancelling.value = true
  try {
    await $fetch(`/api/runs/${props.runId}/cancel`, { method: 'POST' })
    emit('changed')
  }
  catch (e) {
    toastError('Cancel failed', e)
  }
  finally {
    cancelling.value = false
  }
}

const cancellingEnv = ref(false)
async function cancelEnv() {
  cancellingEnv.value = true
  try {
    await $fetch(`/api/sessions/${props.sessionId}/cancel-env`, { method: 'POST' })
    emit('changed')
  }
  catch (e) {
    toastError('Cancel failed', e)
  }
  finally {
    cancellingEnv.value = false
  }
}

const ENV_ACTIONS = {
  stop: { transition: 'stopping', error: 'Stop failed' },
  archive: { transition: 'archiving', error: 'Archive failed' },
  reboot: { transition: 'rebooting', error: 'Reboot failed' },
  restore: { transition: 'restoring', error: 'Restore failed' },
} as const satisfies Record<string, { transition: EnvTransition, error: string }>

async function envAction(action: keyof typeof ENV_ACTIONS) {
  emit('pending', ENV_ACTIONS[action].transition)
  try {
    await $fetch(`/api/runs/${props.runId}/${action === 'restore' ? 'reboot' : action}`, { method: 'POST' })
    emit('changed')
  }
  catch (e) {
    toastError(ENV_ACTIONS[action].error, e)
  }
  finally {
    emit('pending', null)
  }
}

const restarting = ref(false)
async function runAgain() {
  restarting.value = true
  try {
    const created = await $fetch(`/api/runs/${props.runId}/again`, { method: 'POST' })
    emit('started', created.id)
  }
  catch (e) {
    toastError('Failed to start run', e)
  }
  finally {
    restarting.value = false
  }
}

const startingPreview = ref(false)
async function startPreview() {
  startingPreview.value = true
  try {
    const created = await $fetch(`/api/sessions/${props.sessionId}/preview`, { method: 'POST' })
    emit('started', created.id)
  }
  catch (e) {
    toastError('Failed to start the preview', e)
  }
  finally {
    startingPreview.value = false
  }
}

// The tab opens synchronously (popup blockers kill windows opened after an
// await) and navigates once the server confirms the IDE is up.
async function openInVscode() {
  const tab = window.open('about:blank', '_blank')
  // Opened before the await or the popup blocker steps in, so noopener cannot be passed:
  // the IDE host runs session code, which must not be able to redirect this tab.
  if (tab) tab.opener = null
  try {
    const { url } = await $fetch<{ url: string }>(`/api/runs/${props.runId}/ide`, { method: 'POST' })
    if (tab) tab.location.href = url
    else window.open(url, '_blank', 'noopener')
  }
  catch (e) {
    tab?.close()
    toastError('Could not open the IDE', e)
  }
}

const tools = computed(() => can('terminal')
  ? services.value.map(s => ({
      label: KNOWN_SERVICES[s.label]?.label ?? s.label,
      icon: KNOWN_SERVICES[s.label]?.icon ?? 'i-lucide-app-window',
      to: s.url,
    }))
  : [])

const menuItems = computed(() => {
  const lifecycle = [
    ...(can('stop') ? [{ label: 'Stop environment', icon: 'i-lucide-power-off', onSelect: () => envAction('stop') }] : []),
    ...(can('archive') ? [{ label: 'Archive environment', icon: 'i-lucide-archive', onSelect: () => envAction('archive') }] : []),
  ]
  const preview = can('startPreview') && props.primaryAction !== 'startPreview'
    ? [{ label: 'Start preview', icon: 'i-lucide-monitor-play', disabled: startingPreview.value, onSelect: startPreview }]
    : []
  const dbBase = can('replaceDbBase')
    ? [{ label: 'Use database for new sessions', icon: 'i-lucide-database', onSelect: askDbBase }]
    : []
  const remove = [{
    label: 'Delete session',
    icon: 'i-lucide-trash-2',
    color: 'error' as const,
    onSelect: () => { confirmDelete.value = true },
  }]
  const run = can('resume')
    ? [{ label: 'Resume from the failed step', icon: 'i-lucide-step-forward', disabled: retrying.value || !!props.busy, onSelect: retry }]
    : []
  return [run, [...preview, ...lifecycle, ...dbBase, ...remove]].filter(group => group.length)
})

interface PinnedAction {
  label: string
  icon: string
  disabled?: boolean
  onSelect?: () => void
  to?: string
  color?: 'primary' | 'error'
}

const pinned = computed<PinnedAction[]>(() => [
  ...(can('cancelRun')
    ? [{ label: 'Cancel run', icon: 'i-lucide-square', disabled: cancelling.value, onSelect: cancel, color: 'error' as const }]
    : can('cancel')
      ? [{ label: 'Cancel', icon: 'i-lucide-square', disabled: cancellingEnv.value, onSelect: cancelEnv, color: 'error' as const }]
      : []),
  ...(props.primaryAction === 'startPreview'
    ? [{ label: 'Start preview', icon: 'i-lucide-monitor-play', disabled: startingPreview.value, onSelect: startPreview, color: 'primary' as const }]
    : []),
  ...(can('runAgain')
    ? [{ label: 'Run workflow again', icon: 'i-lucide-rotate-ccw', disabled: restarting.value, onSelect: runAgain, color: tone('runAgain') }]
    : []),
  ...(can('retry')
    ? [{ label: 'Retry', icon: 'i-lucide-rotate-ccw', disabled: retrying.value, onSelect: retry, color: tone('retry') }]
    : []),
  ...props.prs.map(pr => ({ label: `Open ${pr.label}`, icon: 'i-lucide-git-pull-request', to: pr.url, color: 'primary' as const })),
  ...(can('reboot') || can('restore')
    ? [{ label: 'Reboot environment', icon: 'i-lucide-power', onSelect: () => envAction(can('restore') ? 'restore' : 'reboot') }]
    : []),
  ...(can('ide')
    ? [{ label: 'Open in IDE', icon: 'i-lucide-code-xml', onSelect: openInVscode }]
    : []),
  ...(can('terminal')
    ? [{ label: 'Terminal', icon: 'i-lucide-square-terminal', onSelect: () => emit('openTerminal') }]
    : []),
  ...tools.value,
])
</script>

<template>
  <div class="flex items-center gap-2">
    <KIconButton
      v-for="item in pinned"
      :key="item.label"
      :color="item.color ?? 'neutral'"
      :variant="item.color ? 'solid' : 'subtle'"
      :icon="item.icon"
      :label="item.label"
      :to="item.to"
      :target="item.to ? '_blank' : undefined"
      :disabled="item.disabled"
      @click="item.onSelect?.()"
    />
    <UDropdownMenu
      :items="menuItems"
      :content="{ align: 'end' }"
    >
      <KIconButton
        variant="subtle"
        icon="i-lucide-ellipsis-vertical"
        label="Session actions"
      />
    </UDropdownMenu>

    <KConfirmModal
      v-model:open="confirmDelete"
      title="Delete session"
      description="This cannot be undone."
      :detail="`Deletes the session with all its runs, logs and its environment.`"
      confirm-label="Delete"
      :loading="deleting"
      @confirm="remove"
    />
    <KModal
      v-model:open="confirmDbBase"
      title="Use this database for new sessions"
      description="It replaces the project's database dump. This cannot be undone."
    >
      <div class="space-y-2 text-sm text-muted">
        <p>Every new session of this project starts from a copy of this session's database, with everything that was changed in it.</p>
        <p>If the branch of this session is not merged yet, new sessions get a database that is ahead of their code until it is.</p>
        <p v-if="can('terminal')">
          The database of this session pauses while it is copied.
        </p>
        <p
          v-if="dbBaseError"
          class="wrap-break-word"
          :style="{ color: 'var(--status-error)' }"
        >
          {{ dbBaseError }}
        </p>
      </div>
      <template #footer>
        <UButton
          size="lg"
          color="error"
          label="Replace the dump"
          :loading="replacingDbBase"
          @click="replaceDbBase"
        />
      </template>
    </KModal>
  </div>
</template>
