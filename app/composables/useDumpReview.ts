import type { MaybeRefOrGetter } from 'vue'
import { computed, ref, shallowRef, toValue, watch } from 'vue'
import { $fetch } from '#imports'
import { formatRowBytes, type DumpTables } from '#shared/utils/dump-tables'
import { errMsg } from '~/utils/dashboard'

/** The tables of a project's dump and which of them to empty. Reads them while `dump` names the dump. */
export function useDumpReview(
  projectId: MaybeRefOrGetter<number | undefined>,
  dump: MaybeRefOrGetter<{ name: string, size?: number | null } | null>,
) {
  const tables = shallowRef<DumpTables | null>(null)
  const selected = ref<string[]>([])
  const loadError = ref<string | null>(null)
  const emptying = ref(false)
  const emptyError = ref<string | null>(null)

  const read = computed(() => {
    const current = toValue(dump)
    return current && `${toValue(projectId)}/${current.name}/${current.size ?? ''}`
  })
  watch(read, async (key) => {
    tables.value = null
    selected.value = []
    loadError.value = null
    emptyError.value = null
    if (!key) return
    try {
      const found = (await $fetch<{ tables: DumpTables }>(`/api/projects/${toValue(projectId)}/dump/tables`)).tables
      if (read.value === key) tables.value = found
    }
    catch (e) {
      if (read.value === key) loadError.value = errMsg(e, 'Could not read the tables of the dump.')
    }
  }, { immediate: true })

  const all = computed(() => tables.value ? [...tables.value.groups.flatMap(g => g.tables), ...tables.value.other] : [])
  const hasTables = computed(() => all.value.length > 0)
  const summary = computed(() => {
    const picked = new Set(selected.value)
    if (!picked.size) return 'Nothing will be emptied'
    const bytes = all.value.reduce((sum, table) => picked.has(table.name) ? sum + table.bytes : sum, 0)
    const count = picked.size === 1 ? '1 table' : `${picked.size} tables`
    return bytes ? `${count}, ${formatRowBytes(bytes)} will be emptied` : `${count}, already empty`
  })

  /** The project as the server answers it, or null when emptying did not start: emptyError says why. */
  async function empty(): Promise<unknown> {
    emptying.value = true
    emptyError.value = null
    try {
      return await $fetch(`/api/projects/${toValue(projectId)}/dump/empty`, { method: 'POST', body: { tables: selected.value } })
    }
    catch (e) {
      emptyError.value = errMsg(e, 'Failed to start emptying the tables.')
      return null
    }
    finally {
      emptying.value = false
    }
  }

  return { tables, hasTables, selected, summary, loadError, emptying, emptyError, empty }
}
