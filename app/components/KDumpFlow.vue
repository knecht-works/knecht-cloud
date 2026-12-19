<script setup lang="ts">
import { ref } from 'vue'
import type { DumpTables } from '#shared/utils/dump-tables'
import type { DumpProgress } from '~/composables/useProjectDump'
import KAlertBanner from '~/components/KAlertBanner.vue'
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
  importError?: string | null
  replaces?: string | null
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
      <UFormField
        label="Database dump"
        :help="replaces ? `Replaces ${replaces} on import.` : undefined"
      >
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
      <KAlertBanner
        v-if="loadError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ loadError }}
        <template #actions>
          <UButton
            size="sm"
            color="neutral"
            variant="subtle"
            label="Choose another file"
            @click="emit('remove')"
          />
        </template>
      </KAlertBanner>
      <KAlertBanner
        v-else-if="tables && !tables.complete"
        tone="warning"
        icon="i-lucide-triangle-alert"
      >
        {{ hasTables
          ? 'The dump could not be read to its end. Tables may be missing.'
          : 'The dump could not be read to its end. No tables were found, so nothing can be emptied.' }}
        <template
          v-if="!hasTables"
          #actions
        >
          <UButton
            size="sm"
            color="neutral"
            variant="subtle"
            label="Choose another file"
            :disabled="disabled"
            @click="emit('remove')"
          />
        </template>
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
            {{ mode === 'current'
              ? 'Checked tables are emptied in the active dump, while their structure stays.'
              : 'Checked tables are imported empty. Their structure stays.' }}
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
        {{ mode === 'current' ? 'No tables found in this dump.' : 'No tables found in this dump. It will be imported as-is.' }}
      </p>
      <KSpinner
        v-else-if="!tables && !loadError"
        class="mx-auto my-8 size-5 text-dimmed"
      />
      <KAlertBanner
        v-if="importError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ importError }}
      </KAlertBanner>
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
      <KAlertBanner
        v-else-if="uploadError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ pickedFileName ? `${pickedFileName}: ${uploadError}` : uploadError }}
        <template #actions>
          <UButton
            size="sm"
            color="neutral"
            variant="subtle"
            label="Choose another file"
            @click="input?.click()"
          />
        </template>
      </KAlertBanner>
      <UButton
        v-else
        label="Choose dump"
        variant="subtle"
        color="neutral"
        @click="input?.click()"
      />
    </UFormField>
  </div>
</template>
