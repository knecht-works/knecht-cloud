<script setup lang="ts" generic="T extends DumpProject">
import { computed, ref, watch } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { useProjectDump, type DumpProject } from '~/composables/useProjectDump'
import { useDumpReview } from '~/composables/useDumpReview'
import { useUploads } from '~/composables/useUploads'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KDumpTables from '~/components/KDumpTables.vue'
import KIconButton from '~/components/KIconButton.vue'
import KInset from '~/components/KInset.vue'
import KSpinner from '~/components/KSpinner.vue'
import { UButton, UIcon } from '#components'

const project = defineModel<T | null | undefined>('project', { required: true })
const props = defineProps<{
  active: boolean
  /** Picked before the project exists: uploaded by the caller once the project is created. */
  pending?: File | null
}>()
const emit = defineEmits<{ pick: [file: File], clear: [] }>()

const { dumpName, uploadKey, uploadUrl, settingsPath, upload, uploadError, progress, failure, uploaded, rebuildBase, cancel } = useProjectDump(project)
watch(upload, (started) => {
  started?.promise.then(uploaded, () => {})
}, { immediate: true })

const { start } = useUploads()
const input = ref<HTMLInputElement>()
function pick() {
  const file = input.value?.files?.[0]
  if (input.value) input.value.value = ''
  if (!file) return
  if (project.value) start({ key: uploadKey.value, url: uploadUrl(file), file, to: settingsPath.value, quiet: true })
  else emit('pick', file)
}

const dump = computed(() => dumpName.value
  ? { name: dumpName.value, size: project.value?.dbDumpSize }
  : props.pending ? { name: props.pending.name, size: props.pending.size } : null)
const base = computed(() => project.value?.dbBase)
// The tables come from the dump file, so they can be chosen while it is imported as it is. That import
// stays out of sight here: choosing tables to empty replaces it.
const editable = computed(() => {
  const replacing = base.value?.state === 'building' && !!base.value.replacing
  return props.active && project.value && dumpName.value && !upload.value && !replacing ? dump.value : null
})
const importing = computed(() => !!editable.value && base.value?.state !== 'ready')
const { tables, hasTables, selected, summary, loadError, emptying, emptyError, empty } = useDumpReview(() => project.value?.id, editable)

/** Empties the checked tables, or imports a dump that has no base yet. False when that did not start. */
async function run(): Promise<boolean> {
  if (!selected.value.length) {
    if (!base.value || base.value.state === 'failed') await rebuildBase()
    return true
  }
  const started = await empty()
  if (started) uploaded(started)
  return !!started
}

defineExpose({
  hasDump: computed(() => !!dump.value || !!progress.value),
  importing,
  canEmpty: computed(() => !!editable.value && !!tables.value && hasTables.value),
  summary,
  selected,
  emptying,
  run,
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <input
      ref="input"
      type="file"
      class="hidden"
      accept=".sql,.gz,.zip"
      @change="pick"
    >
    <KDumpProgress
      v-if="progress && !importing"
      :progress="progress"
      :uploading="!!upload"
      @cancel="cancel"
    />
    <template v-else>
      <KAlertBanner
        v-if="uploadError"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ uploadError }}
      </KAlertBanner>
      <KInset
        v-if="dump"
        flush
        class="flex h-9 items-center gap-2 ps-3 pe-1"
      >
        <UIcon
          name="i-lucide-database"
          class="size-4 flex-none text-dimmed"
        />
        <span class="flex-1 truncate text-xs text-muted">{{ dump.name }}</span>
        <span
          v-if="dump.size"
          class="flex-none text-xs tabular-nums text-dimmed"
        >{{ formatBytes(dump.size) }}</span>
        <KIconButton
          v-if="project"
          size="xs"
          icon="i-lucide-refresh-cw"
          label="Replace dump"
          @click="input?.click()"
        />
        <KIconButton
          v-else
          size="xs"
          icon="i-lucide-x"
          label="Remove dump"
          @click="emit('clear')"
        />
      </KInset>
      <div v-else>
        <UButton
          label="Choose dump"
          variant="subtle"
          color="neutral"
          @click="input?.click()"
        />
        <p class="mt-2 text-xs text-muted">
          A .sql, .sql.gz or .zip file. {{ project ? 'It is imported right after the upload.' : 'It is imported once the project is created.' }}
        </p>
      </div>
      <KAlertBanner
        v-if="failure"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="wrap-break-word"
      >
        {{ failure }}
      </KAlertBanner>
    </template>
    <template v-if="editable">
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
    </template>
  </div>
</template>
