<script setup lang="ts" generic="T extends DumpProject">
import { computed, ref, watch, watchEffect } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { useProjectDump, type DumpProgress, type DumpProject } from '~/composables/useProjectDump'
import { useDumpReview } from '~/composables/useDumpReview'
import { useUploads } from '~/composables/useUploads'
import { showingDbImport } from '~/composables/useDbImportToasts'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KDumpProgress from '~/components/KDumpProgress.vue'
import KDumpTables from '~/components/KDumpTables.vue'
import KIconButton from '~/components/KIconButton.vue'
import KSpinner from '~/components/KSpinner.vue'
import KValueField from '~/components/KValueField.vue'
import { UButton } from '#components'

const project = defineModel<T | null | undefined>('project', { required: true })
const props = defineProps<{
  active: boolean
  /** Set by a caller that uploads the picked file itself, once it has saved what the project needs for it. */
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
  if (props.pending === undefined) start({ key: uploadKey.value, url: uploadUrl(file), file, to: settingsPath.value, quiet: true })
  else emit('pick', file)
}

const dump = computed(() => dumpName.value ? { name: dumpName.value, size: project.value?.dbDumpSize } : null)
// Until the project is saved, the picked dump waits for it as an upload that has not started.
const shownProgress = computed((): DumpProgress | null => progress.value ?? (props.pending
  ? { step: '1/3', label: 'Uploading the dump', percent: 0, detail: `0% of ${formatBytes(props.pending.size)} sent to the server` }
  : null))
function stop() {
  if (props.pending) emit('clear')
  else cancel()
}
const build = computed(() => project.value?.dbBuild)
// The tables come from the dump file, so they can be chosen while it is imported as it is. That import
// stays out of sight here: choosing tables to empty replaces it.
const editable = computed(() => {
  const busy = build.value?.state === 'running' && (build.value.from === 'session' || !!project.value?.dbEmptyTables?.length)
  return props.active && project.value && dumpName.value && !upload.value && !busy ? dump.value : null
})
const importing = computed(() => !!editable.value && !project.value?.dbBase)
watchEffect((onCleanup) => {
  const id = editable.value && project.value?.id
  if (id) onCleanup(showingDbImport(id))
})
const { tables, hasTables, selected, summary, loadError, emptying, emptyError, empty } = useDumpReview(() => project.value?.id, editable)

/** Empties the checked tables, or imports a dump that has no base yet. False when that did not start. */
async function run(): Promise<boolean> {
  if (!selected.value.length) {
    return !!project.value?.dbBase || build.value?.state === 'running' || await rebuildBase()
  }
  const started = await empty()
  if (started) uploaded(started)
  return !!started
}

const errors = computed(() => [uploadError.value, failure.value, loadError.value, emptyError.value].flatMap(e => e || []))

defineExpose({
  hasDump: computed(() => !!dump.value || !!shownProgress.value),
  importing,
  action: computed(() => importing.value ? 'Import' : `Empty ${selected.value.length} ${selected.value.length === 1 ? 'table' : 'tables'}`),
  canEmpty: computed(() => !!editable.value && !!tables.value && hasTables.value),
  summary,
  selected,
  emptying,
  choose: () => input.value?.click(),
  run,
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4">
    <input
      ref="input"
      type="file"
      class="hidden"
      accept=".sql,.gz,.zip"
      @change="pick"
    >
    <KDumpProgress
      v-if="shownProgress && !importing"
      :progress="shownProgress"
      :uploading="!!upload || !!pending"
      @cancel="stop"
    />
    <template v-else>
      <KAlertBanner
        v-for="error in errors"
        :key="error"
        role="alert"
        icon="i-lucide-triangle-alert"
        class="flex-none wrap-break-word"
      >
        {{ error }}
      </KAlertBanner>
      <KValueField
        v-if="dump"
        icon="i-lucide-database"
        :value="dump.name"
        :detail="dump.size ? formatBytes(dump.size) : undefined"
      >
        <KIconButton
          size="xs"
          icon="i-lucide-refresh-cw"
          label="Replace dump"
          @click="input?.click()"
        />
        <slot name="actions" />
        <template
          v-if="editable && !loadError"
          #body
        >
          <KSpinner
            v-if="!tables"
            class="mx-auto my-8 size-5 text-dimmed"
          />
          <template v-else>
            <p
              v-if="!tables.complete"
              class="text-sm text-(--status-amber)"
            >
              {{ hasTables
                ? 'The dump could not be read to its end. Tables may be missing.'
                : 'The dump could not be read to its end. No tables were found, so nothing can be emptied.' }}
            </p>
            <template v-if="hasTables">
              <p class="text-sm font-medium text-highlighted">
                Tables to empty
              </p>
              <KDumpTables
                v-model:selected="selected"
                :tables="tables"
              />
            </template>
            <p
              v-else-if="tables.complete"
              class="text-sm text-muted"
            >
              No tables found in this dump.
            </p>
          </template>
        </template>
      </KValueField>
      <slot
        v-else
        name="empty"
        :choose="() => input?.click()"
      >
        <UButton
          label="Choose dump"
          color="neutral"
          variant="subtle"
          class="self-start"
          @click="input?.click()"
        />
      </slot>
    </template>
  </div>
</template>
