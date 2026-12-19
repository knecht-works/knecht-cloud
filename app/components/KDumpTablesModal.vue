<script setup lang="ts">
import { useDumpReview } from '~/composables/useDumpReview'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpTables from '~/components/KDumpTables.vue'
import KModal from '~/components/KModal.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  projectId: number
  dump: { name: string, size?: number | null } | null
}>()
const emit = defineEmits<{ started: [project: unknown] }>()

const { tables, hasTables, selected, summary, loadError, emptying, emptyError, empty } = useDumpReview(() => props.projectId, () => open.value ? props.dump : null)

async function run() {
  const project = await empty()
  if (project) emit('started', project)
}
</script>

<template>
  <KModal
    v-model:open="open"
    title="Edit database dump"
    :description="dump?.name"
    size="md"
  >
    <div class="flex flex-col gap-4">
      <KAlertBanner
        v-if="loadError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ loadError }}
      </KAlertBanner>
      <KAlertBanner
        v-else-if="tables && !tables.complete"
        tone="warning"
        icon="i-lucide-triangle-alert"
      >
        {{ hasTables
          ? 'The dump could not be read to its end. Tables may be missing.'
          : 'The dump could not be read to its end. No tables were found, so nothing can be emptied.' }}
      </KAlertBanner>
      <div
        v-if="tables && hasTables"
        class="flex flex-col gap-3"
      >
        <div>
          <p class="text-sm font-medium text-highlighted">
            Tables to empty
          </p>
          <p class="mt-0.5 text-xs text-muted">
            Checked tables lose their rows. Their structure stays.
          </p>
        </div>
        <KDumpTables
          v-model:selected="selected"
          :tables="tables"
        />
      </div>
      <p
        v-else-if="tables?.complete"
        class="text-sm text-muted"
      >
        No tables found in this dump.
      </p>
      <KSpinner
        v-else-if="!tables && !loadError"
        class="mx-auto my-8 size-5 text-dimmed"
      />
      <KAlertBanner
        v-if="emptyError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ emptyError }}
      </KAlertBanner>
    </div>
    <template #footer>
      <span
        v-if="tables && hasTables"
        class="me-auto text-sm tabular-nums text-muted"
      >{{ summary }}</span>
      <UButton
        size="lg"
        color="primary"
        label="Empty tables"
        :loading="emptying"
        :disabled="!selected.length"
        @click="run"
      />
    </template>
  </KModal>
</template>
