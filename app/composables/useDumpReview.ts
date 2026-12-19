import type { MaybeRefOrGetter } from 'vue'
import { computed, ref, shallowRef, toValue, watch } from 'vue'
import { $fetch } from '#imports'
import { formatBytes } from '#shared/utils/bytes'
import { preselectedTables, type DumpTables } from '#shared/utils/dump-tables'
import { errMsg } from '~/utils/dashboard'

export type DumpReviewTarget
  = | { source: 'upload', name: string, size: number, reading: boolean }
    | { source: 'current', name: string, size?: number | null }

export function useDumpReview(
  projectId: MaybeRefOrGetter<number | undefined>,
  target: MaybeRefOrGetter<DumpReviewTarget | null | undefined>,
) {
  const tables = shallowRef<DumpTables | null>(null)
  const selected = ref<string[]>([])
  const loadError = ref<string | null>(null)
  const importing = ref(false)
  const importError = ref<string | null>(null)

  const read = computed(() => {
    const current = toValue(target)
    if (!current) return null
    if (current.source === 'upload' && current.reading) return null
    return `${toValue(projectId)}/${current.source}/${current.name}/${current.size ?? ''}`
  })
  watch(read, async (key) => {
    tables.value = null
    selected.value = []
    loadError.value = null
    importError.value = null
    if (!key) return
    const current = toValue(target)!
    const url = current.source === 'current'
      ? `/api/projects/${toValue(projectId)}/dump/tables`
      : `/api/projects/${toValue(projectId)}/dump/upload`
    try {
      const found = (await $fetch<{ tables: DumpTables | null }>(url)).tables
      if (read.value !== key || !found) return
      tables.value = found
      selected.value = current.source === 'current' ? [] : preselectedTables(found)
    }
    catch (e) {
      if (read.value === key) loadError.value = errMsg(e, 'Could not load the tables of the dump.')
    }
  }, { immediate: true })

  const all = computed(() => tables.value ? [...tables.value.groups.flatMap(g => g.tables), ...tables.value.accounts, ...tables.value.other] : [])
  const hasTables = computed(() => all.value.length > 0)
  const summary = computed(() => {
    const picked = new Set(selected.value)
    if (!picked.size) return 'Nothing will be emptied'
    const bytes = all.value.reduce((sum, table) => picked.has(table.name) ? sum + table.bytes : sum, 0)
    return `${picked.size === 1 ? '1 table' : `${picked.size} tables`}, ${formatBytes(bytes)} will be emptied`
  })

  /** The project as the server answers it, or null when the import did not start: importError says why. */
  async function startImport(): Promise<unknown> {
    const current = toValue(target)
    if (!current) return null
    importing.value = true
    importError.value = null
    try {
      return await $fetch(`/api/projects/${toValue(projectId)}/dump/import`, {
        method: 'POST',
        body: current.source === 'current'
          ? { tables: selected.value, source: 'current' }
          : { tables: selected.value },
      })
    }
    catch (e) {
      importError.value = errMsg(e, 'Failed to start the import.')
      return null
    }
    finally {
      importing.value = false
    }
  }

  return { tables, hasTables, selected, summary, loadError, importing, importError, startImport }
}
