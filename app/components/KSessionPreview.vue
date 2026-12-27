<script setup lang="ts">
import type { SessionRequestAction } from '~/composables/useSessionActions'
import type { SessionDetail } from '~/utils/session'
import { isActiveStatus } from '#shared/utils/run'
import { computed } from 'vue'
import { previewOnline, sessionRun } from '~/utils/session'
import KEnvLifecycle from '~/components/KEnvLifecycle.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'

const props = defineProps<{
  session: SessionDetail
  acting: boolean
}>()

defineEmits<{
  act: [action: SessionRequestAction]
}>()

const online = computed(() => previewOnline(props.session))
const busy = computed(() => props.session.envTransition
  ?? (isActiveStatus(sessionRun(props.session).status) && !online.value ? 'booting' : null))
</script>

<template>
  <KPreviewBrowser
    v-if="session.preview !== 'none' && session.hasPreviewTarget"
    :session-id="session.id"
    :hosts="session.previewHosts"
    :online="online"
    :busy="busy"
  >
    <template #actions>
      <slot name="actions" />
    </template>
    <KEnvLifecycle
      :session="session"
      :acting="acting"
      @act="$emit('act', $event)"
    />
  </KPreviewBrowser>
</template>
