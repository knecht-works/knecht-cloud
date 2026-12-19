<script setup lang="ts">
import type { DumpUpload } from '#shared/utils/dump-tables'
import { useDumpReview } from '~/composables/useDumpReview'
import KDumpTables from '~/components/KDumpTables.vue'
import KModal from '~/components/KModal.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  projectId: number
  upload: DumpUpload | null
}>()
const emit = defineEmits<{ imported: [project: unknown], discard: [] }>()

const { tables, selected, summary, loadError, importing, importError, startImport } = useDumpReview(() => props.projectId, () => props.upload)

async function run() {
  const project = await startImport()
  if (project) emit('imported', project)
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="`Import ${upload?.name ?? 'the dump'}`"
    description="Checked tables are emptied."
    size="md"
  >
    <KDumpTables
      v-if="tables"
      v-model:selected="selected"
      :tables="tables"
    />
    <p
      v-else-if="loadError"
      role="alert"
      class="text-sm"
      :style="{ color: 'var(--status-error)' }"
    >
      {{ loadError }}
    </p>
    <KSpinner
      v-else
      class="mx-auto my-8 size-5 text-dimmed"
    />
    <template #footer>
      <span
        v-if="importError"
        role="alert"
        class="me-auto min-w-0 wrap-break-word text-xs"
        :style="{ color: 'var(--status-error)' }"
      >{{ importError }}</span>
      <span
        v-else-if="tables"
        class="me-auto text-sm tabular-nums text-muted"
      >{{ summary }}</span>
      <UButton
        size="lg"
        color="neutral"
        variant="subtle"
        label="Discard"
        :disabled="importing"
        @click="emit('discard')"
      />
      <UButton
        size="lg"
        color="primary"
        label="Import"
        :loading="importing"
        :disabled="!tables"
        @click="run"
      />
    </template>
  </KModal>
</template>
