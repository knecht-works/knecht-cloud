<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSession } from '~/composables/useSessions'
import { useSessionActions } from '~/composables/useSessionActions'
import { useSessionLogs } from '~/composables/useSessionLogs'
import { RUN_STATUS_META } from '~/utils/dashboard'
import { sessionRun } from '~/utils/session'
import KRunFailure from '~/components/KRunFailure.vue'
import KRunLog from '~/components/KRunLog.vue'
import KPanel from '~/components/KPanel.vue'
import KPreviewShareButton from '~/components/KPreviewShareButton.vue'
import KSessionActions from '~/components/KSessionActions.vue'
import KSessionChat from '~/components/KSessionChat.vue'
import KSessionHeader from '~/components/KSessionHeader.vue'
import KSessionMissing from '~/components/KSessionMissing.vue'
import KSessionPreview from '~/components/KSessionPreview.vue'
import KSessionTerminalModal from '~/components/KSessionTerminalModal.vue'
import KSpinner from '~/components/KSpinner.vue'

const props = defineProps<{
  sessionId: number
  projectId: number
}>()

const emit = defineEmits<{
  deleted: []
  opened: [sessionId: number]
}>()

const { session: loaded, missing, ready } = useSession(props.sessionId)
const { shown: session, acting, act } = useSessionActions(loaded)
const run = computed(() => session.value && sessionRun(session.value))

const followupActive = ref(false)
const { logs, status: logStatus } = useSessionLogs(props.sessionId, () => session.value?.runs ?? [], () => followupActive.value)
const terminalOpen = ref(false)

// The page stays on the deleted session until the next one is loaded, and must not call it missing meanwhile.
const deleted = ref(false)
function onDeleted() {
  deleted.value = true
  emit('deleted')
}

// The parent's Suspense keeps the previous session on screen until this one is loaded.
await ready
</script>

<template>
  <KSessionMissing
    v-if="(missing && !deleted) || (session && session.projectId !== projectId)"
    :project-id="projectId"
  />
  <!-- min-w-0: without it one long log line widens the 1fr grid track and pushes the sidebar off-screen. -->
  <div
    v-else-if="session && run"
    class="flex min-w-0 flex-col gap-4.5"
  >
    <KSessionHeader :session="session">
      <KSessionActions
        :session="session"
        :acting="acting"
        @act="act"
        @open-terminal="terminalOpen = true"
        @deleted="onDeleted"
      />
    </KSessionHeader>
    <KRunFailure
      v-if="run.status === 'failed'"
      :run="run"
    />

    <KSessionPreview
      :session="session"
      :acting="acting"
      @act="act"
      @opened="emit('opened', $event)"
    >
      <template #actions>
        <KPreviewShareButton :session-id="session.id" />
      </template>
    </KSessionPreview>

    <KSessionChat
      v-model:active="followupActive"
      :session="session"
    />

    <KPanel
      v-if="logStatus"
      title="Log"
      icon="i-lucide-list-checks"
      :pad="0"
    >
      <template #action>
        <span
          class="text-xs"
          :style="{ color: RUN_STATUS_META[logStatus].text }"
        >{{ RUN_STATUS_META[logStatus].label }}</span>
      </template>
      <KRunLog
        :runs="logs"
        resizable
      />
    </KPanel>

    <KSessionTerminalModal
      v-model:open="terminalOpen"
      :session-id="session.id"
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
