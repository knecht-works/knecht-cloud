<script setup lang="ts">
import { computed } from 'vue'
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
const hasTables = computed(() => !!tables.value && (tables.value.groups.some(g => g.tables.length) || tables.value.accounts.length > 0 || tables.value.other.length > 0))

async function run() {
  const project = await startImport()
  if (project) emit('imported', project)
}
</script>

<template>
  <KModal
    v-model:open="open"
    :title="`Import ${upload?.name ?? 'the dump'}`"
    :description="tables && !hasTables ? 'No tables found in this dump.' : 'Checked tables are emptied.'"
    size="md"
  >
    <KDumpTables
      v-if="tables && hasTables"
      v-model:selected="selected"
      :tables="tables"
    />
    <p
      v-else-if="tables"
      class="text-sm text-muted"
    >
      The dump will be imported as-is without emptying any tables.
    </p>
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
        v-else-if="hasTables"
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
