<script setup lang="ts">
import type { SessionAction } from '#shared/utils/session'
import type { SessionRequestAction } from '~/composables/useSessionActions'
import type { SessionDetail } from '~/utils/session'
import { useToastError } from '~/composables/useToastError'
import { computed, ref } from 'vue'
import { useSessionServices } from '~/composables/useSessions'
import { $fetch, useToast } from '#imports'
import { errMsg } from '~/utils/dashboard'
import { sessionPrs } from '~/utils/session'
import KConfirmModal from '~/components/KConfirmModal.vue'
import KIconButton from '~/components/KIconButton.vue'
import KModal from '~/components/KModal.vue'
import { UButton, UDropdownMenu } from '#components'

const props = defineProps<{
  session: SessionDetail
  acting: boolean
}>()

const emit = defineEmits<{
  act: [action: SessionRequestAction]
  deleted: []
  openTerminal: []
}>()

const toast = useToast()
const toastError = useToastError()

const can = (action: SessionAction) => props.session.actions.includes(action)

const { data: services } = useSessionServices(() => props.session)
const KNOWN_SERVICES: Record<string, { label: string, icon: string }> = {
  mailpit: { label: 'Mailpit', icon: 'i-lucide-mail' },
  adminer: { label: 'Adminer', icon: 'i-lucide-database' },
  phpmyadmin: { label: 'phpMyAdmin', icon: 'i-lucide-database' },
}

const confirmDelete = ref(false)
const deleting = ref(false)
async function remove() {
  deleting.value = true
  try {
    await $fetch(`/api/sessions/${props.session.id}`, { method: 'DELETE' })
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
    await $fetch(`/api/sessions/${props.session.id}/db-base`, { method: 'POST' })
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

// The tab opens synchronously (popup blockers kill windows opened after an
// await) and navigates once the server confirms the IDE is up.
async function openInVscode() {
  const tab = window.open('about:blank', '_blank')
  // Opened before the await or the popup blocker steps in, so noopener cannot be passed:
  // the IDE host runs session code, which must not be able to redirect this tab.
  if (tab) tab.opener = null
  try {
    const { url } = await $fetch<{ url: string }>(`/api/sessions/${props.session.id}/ide`, { method: 'POST' })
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

interface Item {
  label: string
  icon: string
  disabled?: boolean
  onSelect?: () => void
  to?: string
  color?: 'primary' | 'error'
}

const requestLabels = computed<Record<SessionRequestAction, Pick<Item, 'label' | 'icon'>>>(() => ({
  cancelRun: { label: 'Cancel run', icon: 'i-lucide-square' },
  cancel: { label: 'Cancel', icon: 'i-lucide-square' },
  runAgain: { label: 'Run workflow again', icon: 'i-lucide-rotate-ccw' },
  // Beside a new run in the menu, a bare "Retry" would not say what it goes on from.
  retry: props.session.primaryAction === 'retry'
    ? { label: 'Retry', icon: 'i-lucide-rotate-ccw' }
    : { label: 'Resume from the failed step', icon: 'i-lucide-step-forward' },
  // A running environment can only be missing its preview.
  start: props.session.envState === 'up'
    ? { label: 'Start preview', icon: 'i-lucide-monitor-play' }
    : { label: 'Start environment', icon: 'i-lucide-power' },
  startPreview: { label: 'Start preview', icon: 'i-lucide-monitor-play' },
  stop: { label: 'Stop environment', icon: 'i-lucide-power-off' },
  archive: { label: 'Archive environment', icon: 'i-lucide-archive' },
}))

function requestItems(actions: SessionRequestAction[], color?: Item['color']): Item[] {
  return actions.filter(can).map(action => ({
    ...requestLabels.value[action],
    color,
    disabled: props.acting,
    onSelect: () => emit('act', action),
  }))
}

const menuItems = computed(() => {
  const secondary = (actions: SessionRequestAction[]) => requestItems(actions.filter(a => a !== props.session.primaryAction))
  const dbBase = can('replaceDbBase')
    ? [{ label: 'Use database for new sessions', icon: 'i-lucide-database', onSelect: askDbBase }]
    : []
  const remove = [{
    label: 'Delete session',
    icon: 'i-lucide-trash-2',
    color: 'error' as const,
    onSelect: () => { confirmDelete.value = true },
  }]
  return [secondary(['retry']), [...secondary(['startPreview', 'start', 'stop', 'archive']), ...dbBase, ...remove]].filter(group => group.length)
})

const pinned = computed<Item[]>(() => [
  ...requestItems(['cancelRun', 'cancel'], 'error'),
  ...requestItems(props.session.primaryAction ? [props.session.primaryAction] : [], 'primary'),
  // Pull requests of an earlier run belong to the session as much as those of the latest.
  ...sessionPrs(props.session).map(pr => ({ label: `Open Pull Request ${pr.ref}`.trim(), icon: 'i-lucide-git-pull-request', to: pr.url, color: 'primary' as const })),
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
