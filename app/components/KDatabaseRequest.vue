<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { $fetch } from '#imports'
import type { DATABASE_ANSWERS, RequestOf } from '#shared/utils/agent-requests'
import { useProjectDump } from '~/composables/useProjectDump'
import { useProject } from '~/composables/useProjects'
import { errMsg } from '~/utils/dashboard'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KInsetFooter from '~/components/KInsetFooter.vue'
import KValueField from '~/components/KValueField.vue'
import { UButton } from '#components'

type Answer = (typeof DATABASE_ANSWERS)[keyof typeof DATABASE_ANSWERS][number]

const props = defineProps<{ sessionId: number, projectId: number, request: RequestOf<'dump' | 'database'> }>()
const emit = defineEmits<{ changed: [] }>()

const { data: project } = useProject(props.projectId)
const flow = useTemplateRef<{ hasDump: boolean, importing: boolean, canEmpty: boolean, choose: () => void, run: () => Promise<boolean> }>('flow')

// The dump that is saved already is not the one to choose here: only one picked now replaces the database of the preview.
const { upload } = useProjectDump(project)
const picked = ref(false)
watch(upload, (started) => {
  if (!started) return
  picked.value = true
  started.promise.catch(() => picked.value = false)
})
const usesDump = computed(() => !!flow.value?.hasDump && (picked.value || props.request.kind === 'dump'))
const ready = computed(() => !upload.value && (flow.value?.importing || flow.value?.canEmpty || !!project.value?.dbBase))

const sending = ref<Answer | null>(null)
const error = ref('')
// An answered request is gone with the next load, so it stays busy until then.
async function answer(value: Answer) {
  if (sending.value) return
  sending.value = value
  error.value = ''
  try {
    if (value === 'uploaded' && !await flow.value?.run()) {
      sending.value = null
      return
    }
    await $fetch(`/api/sessions/${props.sessionId}/answers`, { method: 'POST', body: { answers: [{ id: props.request.id, value }] } })
  }
  catch (e) {
    error.value = errMsg(e, 'Could not send the answer. Try again.')
    sending.value = null
  }
  emit('changed')
}
</script>

<template>
  <KInset
    flush
    class="text-sm"
  >
    <div class="flex flex-col gap-3 px-3.5 py-3">
      <p class="whitespace-pre-line text-default wrap-anywhere">
        {{ request.text }}
      </p>
      <KAlertBanner
        v-if="error"
        role="alert"
        icon="i-lucide-triangle-alert"
      >
        {{ error }}
      </KAlertBanner>
      <div
        v-if="request.kind === 'database' && !usesDump"
        class="flex items-center gap-2"
      >
        <KValueField
          icon="i-lucide-database"
          value="Database of this preview"
          class="min-w-0 flex-1"
        >
          <KIconButton
            size="xs"
            icon="i-lucide-refresh-cw"
            label="Use another dump"
            :disabled="!!sending"
            @click="flow?.choose()"
          />
        </KValueField>
        <KIconButton
          icon="i-lucide-save"
          label="Save database"
          color="primary"
          size="md"
          variant="solid"
          :loading="sending === 'save'"
          @click="answer('save')"
        />
      </div>
      <KDumpFlow
        v-show="request.kind === 'dump' || picked"
        ref="flow"
        v-model:project="project"
        active
      >
        <template #empty="{ choose }">
          <div
            v-if="request.kind === 'dump'"
            class="flex flex-wrap gap-2"
          >
            <UButton
              label="Choose dump"
              color="neutral"
              variant="subtle"
              :disabled="!!sending"
              @click="choose"
            />
            <UButton
              label="Create new site"
              color="neutral"
              variant="subtle"
              :loading="sending === 'create'"
              @click="answer('create')"
            />
          </div>
        </template>
      </KDumpFlow>
      <UButton
        v-if="usesDump && !upload"
        label="Use this dump"
        color="primary"
        class="self-start"
        :loading="sending === 'uploaded'"
        :disabled="!ready"
        @click="answer('uploaded')"
      />
    </div>
    <KInsetFooter
      v-if="request.kind === 'database' || usesDump"
      icon="i-lucide-database"
    >
      Every new session starts with a copy.
    </KInsetFooter>
  </KInset>
</template>
