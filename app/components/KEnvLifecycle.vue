<script setup lang="ts">
import type { SessionRequestAction } from '~/composables/useSessionActions'
import type { SessionDetail } from '~/utils/session'
import type { PrimaryAction } from '#shared/utils/session'
import { computed } from 'vue'
import KEmptyState from '~/components/KEmptyState.vue'
import { NuxtTime } from '#components'

const props = defineProps<{
  session: SessionDetail
  acting: boolean
  restarting: boolean
  canStartOver: boolean
}>()

const emit = defineEmits<{
  act: [action: SessionRequestAction]
  startOver: []
}>()

const canStart = computed(() => props.session.actions.includes('start'))

// Names the button there is: the one step the session's header offers too.
const FINISH: Record<PrimaryAction, { label: string, text: string }> = {
  start: { label: 'Start', text: 'Start the environment to finish the boot.' },
  startPreview: { label: 'Start', text: 'Start the environment to finish the boot.' },
  retry: { label: 'Retry', text: 'Retry the run to boot it.' },
  runAgain: { label: 'Run again', text: 'Run the workflow again to boot it.' },
}
const finish = computed(() => props.session.primaryAction && { action: props.session.primaryAction, ...FINISH[props.session.primaryAction] })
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
    v-else-if="session.preview === 'unfinished'"
    icon="i-lucide-monitor-off"
    :action-label="finish?.label"
    :action-disabled="acting"
    class="p-0!"
    @action="finish && emit('act', finish.action)"
  >
    The last run ended before the preview was up. {{ finish?.text }}
  </KEmptyState>
  <KEmptyState
    v-else-if="session.envState === 'down'"
    icon="i-lucide-monitor-off"
    :action-label="canStartOver ? 'Run in a new session' : undefined"
    class="p-0!"
    @action="emit('startOver')"
  >
    This session's environment and its archive are gone, so there is nothing left to
    restore. {{ canStartOver ? 'Run the workflow in a new session to get a fresh environment.' : 'Start a new session to go on.' }}
  </KEmptyState>
  <KEmptyState
    v-else
    icon="i-lucide-monitor-off"
    action-label="Start"
    :action-disabled="!canStart || acting"
    class="p-0!"
    @action="emit('act', 'start')"
  >
    <template v-if="session.envState === 'stopped'">
      The environment is stopped. Start it to work in it again.
    </template>
    <template v-else-if="session.envState === 'archived'">
      This environment was archived. Its exact code state and database are kept
      <template v-if="session.archiveExpiresAt">
        until
        <NuxtTime
          :datetime="session.archiveExpiresAt"
          day="numeric"
          month="short"
          year="numeric"
        />,
      </template>
      <template v-else>
        until you delete the session,
      </template>
      and starting it takes a few minutes.
    </template>
    <template v-else>
      The preview of this session is not running. Start it to boot it with the
      project's database and boot commands.
    </template>
  </KEmptyState>
</template>
