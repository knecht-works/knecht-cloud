<script setup lang="ts">
import { ref } from 'vue'
import type { DumpTables } from '#shared/utils/dump-tables'
import type { DumpProgress } from '~/composables/useProjectDump'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KDumpTables from '~/components/KDumpTables.vue'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UFormField, UIcon } from '#components'

const selected = defineModel<string[]>('selected', { required: true })

defineProps<{
  fileName: string | null
  mode?: 'upload' | 'current'
  databaseLabel?: string
  progress: DumpProgress | null
  uploading: boolean
  uploadError?: string | null
  pickedFileName?: string
  tables: DumpTables | null
  hasTables: boolean
  loadError: string | null
  disabled?: boolean
}>()

const emit = defineEmits<{
  pick: [file: File]
  remove: []
  cancel: []
}>()

const input = ref<HTMLInputElement>()
function onPick() {
  const file = input.value?.files?.[0]
  if (input.value) input.value.value = ''
  if (file) emit('pick', file)
}
</script>

<template>
  <div class="flex flex-1 flex-col space-y-4">
    <template v-if="fileName && !progress">
      <UFormField label="Database dump">
        <KInset
          flush
          class="flex h-9 items-center gap-2 ps-3 pe-1"
        >
          <UIcon
            name="i-lucide-database"
            class="size-4 flex-none text-primary"
          />
          <span class="flex-1 truncate text-xs text-muted">{{ fileName }}</span>
          <UButton
            v-if="mode === 'current'"
            size="xs"
            color="neutral"
            variant="subtle"
            label="Replace"
            :disabled="disabled"
            @click="emit('remove')"
          />
          <KIconButton
            v-else
            size="xs"
            icon="i-lucide-x"
            label="Remove dump"
            :disabled="disabled"
            @click="emit('remove')"
          />
        </KInset>
      </UFormField>
      <div
        v-if="tables && hasTables"
        class="flex flex-col gap-3"
      >
        <div>
          <p class="text-sm font-medium text-highlighted">
            Tables to empty
          </p>
          <p class="mt-0.5 text-xs text-muted">
            {{ mode === 'current'
              ? 'Checked tables are emptied in the active dump, while their structure stays.'
              : 'Checked tables are emptied before import, while their structure stays.' }}
          </p>
        </div>
        <KDumpTables
          v-model:selected="selected"
          :tables="tables"
        />
      </div>
      <p
        v-else-if="tables"
        class="text-sm text-muted"
      >
        No tables found in this dump. It will be imported as-is.
      </p>
      <p
        v-else-if="loadError"
        role="alert"
        class="text-xs"
        :style="{ color: 'var(--status-error)' }"
      >
        {{ loadError }}
      </p>
      <KSpinner
        v-else
        class="mx-auto my-8 size-5 text-dimmed"
      />
    </template>
    <UFormField
      v-else
      label="Database dump"
      :help="databaseLabel ? `Choose a ${databaseLabel} dump (.sql, .sql.gz or .zip).` : 'Choose a .sql, .sql.gz or .zip dump.'"
    >
      <input
        ref="input"
        type="file"
        class="hidden"
        accept=".sql,.gz,.zip"
        @change="onPick"
      >
      <KDumpProgress
        v-if="progress"
        :progress="progress"
        :uploading="uploading"
        @cancel="emit('cancel')"
      />
      <template v-else>
        <UButton
          :label="uploadError ? 'Choose another dump' : 'Choose dump'"
          variant="subtle"
          color="neutral"
          @click="input?.click()"
        />
        <p
          v-if="uploadError"
          role="alert"
          class="mt-2 wrap-break-word text-xs"
          :style="{ color: 'var(--status-error)' }"
        >
          {{ pickedFileName ? `${pickedFileName}: ${uploadError}` : uploadError }}
        </p>
      </template>
    </UFormField>
  </div>
</template>
