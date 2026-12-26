<script setup lang="ts">
import { useToastError } from '~/composables/useToastError'
import type { SessionRequestAction } from '~/composables/useSessionActions'
import type { SessionDetail } from '~/utils/session'
import { isActiveStatus } from '#shared/utils/run'
import { computed, ref } from 'vue'
import { $fetch } from '#imports'
import { previewOnline, sessionRun } from '~/utils/session'
import KEnvLifecycle from '~/components/KEnvLifecycle.vue'
import KPreviewBrowser from '~/components/KPreviewBrowser.vue'

const props = defineProps<{
  session: SessionDetail
  acting: boolean
}>()

const emit = defineEmits<{
  act: [action: SessionRequestAction]
  opened: [sessionId: number]
}>()

const online = computed(() => previewOnline(props.session))
const busy = computed(() => props.session.envTransition
  ?? (isActiveStatus(sessionRun(props.session).status) && !online.value ? 'booting' : null))

const toastError = useToastError()

const lastWorkflowId = computed(() => props.session.runs.find(r => r.workflowId !== null)?.workflowId ?? null)
// Deliberately without the session's branch: a create-branch step overwrote it with the work branch.
const restarting = ref(false)
async function startOver() {
  restarting.value = true
  try {
    const run = await $fetch('/api/runs', {
      method: 'POST',
      body: { projectId: props.session.projectId, workflowId: lastWorkflowId.value },
    })
    emit('opened', run.sessionId)
  }
  catch (e) {
    restarting.value = false
    toastError('Failed to start run', e)
  }
}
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
      :restarting="restarting"
      :can-start-over="lastWorkflowId !== null"
      @act="$emit('act', $event)"
      @start-over="startOver"
    />
  </KPreviewBrowser>
</template>
