<script setup lang="ts">
import type { EnvState, SessionAction } from '#shared/utils/run'
import KEmptyState from '~/components/KEmptyState.vue'
import { NuxtTime } from '#components'

const props = defineProps<{
  actions: SessionAction[]
  envState: EnvState
  workflowId: number | null
  previewLost: boolean
  bootUnfinished: boolean
  archiveExpiresAt: string | null
  restarting: boolean
}>()

const can = (action: SessionAction) => props.actions.includes(action)

defineEmits<{
  revive: []
  runAgain: []
}>()
</script>

<template>
  <KEmptyState
    v-if="restarting"
    knecht="working"
    class="p-0!"
  >
    Knecht is starting a new run. It opens as soon as it exists.
  </KEmptyState>
  <KEmptyState
    v-else-if="envState === 'stopped' && !bootUnfinished"
    icon="i-lucide-monitor-off"
    action-label="Reboot"
    :action-disabled="!can('reboot')"
    class="p-0!"
    @action="$emit('revive')"
  >
    The environment is stopped. Reboot it to work in it again.
  </KEmptyState>
  <KEmptyState
    v-else-if="envState === 'archived'"
    icon="i-lucide-monitor-off"
    action-label="Restore"
    :action-disabled="!can('restore')"
    class="p-0!"
    @action="$emit('revive')"
  >
    This environment was archived. Its exact code state and database are kept
    <template v-if="archiveExpiresAt">
      until
      <NuxtTime
        :datetime="archiveExpiresAt"
        day="numeric"
        month="short"
        year="numeric"
      />,
    </template>
    <template v-else>
      until you delete the session,
    </template>
    and restoring rebuilds it in a few minutes.
  </KEmptyState>
  <KEmptyState
    v-else-if="envState === 'down'"
    icon="i-lucide-monitor-off"
    :action-label="workflowId ? 'Run again' : undefined"
    class="p-0!"
    @action="$emit('runAgain')"
  >
    This run's environment and its archive are gone, so there is nothing left to
    restore. {{ workflowId ? 'Run the workflow again to get a fresh environment.' : 'Its workflow was deleted, so it cannot run again.' }}
  </KEmptyState>
  <KEmptyState
    v-else-if="previewLost"
    icon="i-lucide-monitor-off"
    action-label="Boot preview"
    :action-disabled="!can('bootPreview')"
    class="p-0!"
    @action="$emit('revive')"
  >
    The preview of this session is not running. Boot it to bring it back with the
    project's database and boot commands.
  </KEmptyState>
  <KEmptyState
    v-else
    icon="i-lucide-monitor-off"
    class="p-0!"
  >
    The boot step didn't finish, so this run has no preview. Retry the run to boot it.
  </KEmptyState>
</template>
