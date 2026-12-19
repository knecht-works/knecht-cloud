<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DumpUpload } from '#shared/utils/dump-tables'
import type { DumpProgress } from '~/composables/useProjectDump'
import { useDumpReview, type DumpReviewTarget } from '~/composables/useDumpReview'
import { useUploads } from '~/composables/useUploads'
import KDumpFlow from '~/components/KDumpFlow.vue'
import KModal from '~/components/KModal.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  projectId: number
  mode: 'upload' | 'edit'
  currentDump: { name: string, size: number | null } | null
  waitingUpload: DumpUpload | null
  uploadKey: string
  uploadUrl: (file: File) => string
  settingsPath: string
  progress: DumpProgress | null
  uploading: boolean
  uploadError?: string | null
}>()
const emit = defineEmits<{
  imported: [project: unknown]
  discard: []
  cancel: []
}>()

const { start: startUpload } = useUploads()
const replacingCurrent = ref(false)
const pickedFileName = ref('')

watch(open, (isOpen) => {
  if (!isOpen) {
    replacingCurrent.value = false
    pickedFileName.value = ''
  }
})

const target = computed((): DumpReviewTarget | null => {
  if (props.progress) return null
  if (props.waitingUpload) return { source: 'upload', ...props.waitingUpload }
  if (props.mode === 'edit' && props.currentDump && !replacingCurrent.value) {
    return { source: 'current', name: props.currentDump.name, size: props.currentDump.size }
  }
  return null
})

const { tables, hasTables, selected, summary, loadError, importing, importError, startImport } = useDumpReview(() => props.projectId, target)

const isCurrent = computed(() => target.value?.source === 'current')

function pick(file: File) {
  pickedFileName.value = file.name
  startUpload({ key: props.uploadKey, url: props.uploadUrl(file), file, to: props.settingsPath, quiet: true })
}

function remove() {
  if (props.waitingUpload) {
    if (props.mode === 'edit') replacingCurrent.value = true
    emit('discard')
  }
  else if (props.mode === 'edit') {
    replacingCurrent.value = true
  }
}

async function run() {
  const project = await startImport()
  if (project) emit('imported', project)
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="isCurrent ? 'Edit database dump' : 'Import database dump'"
    :description="isCurrent ? 'Empty additional tables or replace the current dump.' : 'Upload a dump, choose tables to empty, and import it.'"
    size="md"
    :min-height="360"
  >
    <KDumpFlow
      v-model:selected="selected"
      :file-name="target?.name ?? null"
      :mode="target?.source ?? 'upload'"
      :progress="progress"
      :uploading="uploading"
      :upload-error="uploadError"
      :picked-file-name="pickedFileName"
      :tables="tables"
      :has-tables="hasTables"
      :load-error="loadError"
      :disabled="importing"
      @pick="pick"
      @remove="remove"
      @cancel="emit('cancel')"
    />
    <template #footer>
      <span
        v-if="importError"
        role="alert"
        class="me-auto min-w-0 wrap-break-word text-xs"
        :style="{ color: 'var(--status-error)' }"
      >{{ importError }}</span>
      <span
        v-else-if="tables && hasTables"
        class="me-auto text-sm tabular-nums text-muted"
      >{{ summary }}</span>
      <UButton
        size="lg"
        color="primary"
        :label="isCurrent ? 'Empty tables' : 'Import'"
        :loading="importing"
        :disabled="!tables || (isCurrent && !selected.length)"
        @click="run"
      />
    </template>
  </KModal>
</template>
