<script setup lang="ts">
import { computed } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import type { DumpUpload } from '#shared/utils/dump-tables'
import { useDumpReview } from '~/composables/useDumpReview'
import { frameworkMeta } from '~/utils/dashboard'
import KDumpTables from '~/components/KDumpTables.vue'
import KModal from '~/components/KModal.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  projectId: number
  upload: DumpUpload | null
  framework: string | null | undefined
}>()
const emit = defineEmits<{ imported: [project: unknown], discard: [] }>()

const { tables, selected, tableCount, summary, loadError, importing, importError, startImport } = useDumpReview(() => props.projectId, () => props.upload)
const stack = computed(() => props.framework ? frameworkMeta(props.framework).label : null)
const description = computed(() => [
  props.upload && formatBytes(props.upload.size),
  tables.value && (tableCount.value === 1 ? '1 table' : `${tableCount.value} tables`),
  stack.value,
].filter(Boolean).join(' · '))

async function run() {
  const project = await startImport()
  if (project) emit('imported', project)
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="`Import ${upload?.name ?? 'the dump'}`"
    :description="description"
    size="md"
  >
    <KDumpTables
      v-if="tables"
      v-model:selected="selected"
      :tables="tables"
      :stack="stack"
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
