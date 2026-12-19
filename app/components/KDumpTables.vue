<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { DUMP_TABLE_GROUPS, type DumpTable, type DumpTables } from '#shared/utils/dump-tables'
import KAlertBanner from '~/components/KAlertBanner.vue'
import { UCheckbox, UIcon, UInput } from '#components'

const props = defineProps<{
  tables: DumpTables
  stack: string | null
}>()
const selected = defineModel<string[]>('selected', { required: true })

interface Section {
  id: string
  label: string
  tables: DumpTable[]
  note?: string
  // 'group' is picked as a whole, 'single' only table by table, 'locked' never.
  pick: 'group' | 'single' | 'locked'
}

const sections = computed((): Section[] => [
  ...props.tables.groups.map(group => ({
    id: group.id,
    label: DUMP_TABLE_GROUPS.find(g => g.id === group.id)!.label,
    tables: group.tables,
    note: group.id === 'maybe' ? 'Found by column names and the first rows. Knecht does not know whether the site works without them.' : undefined,
    pick: 'group' as const,
  })),
  { id: 'accounts', label: 'Accounts', tables: props.tables.accounts, note: 'Kept so you can log in.', pick: 'locked' as const },
  { id: 'other', label: 'All other tables', tables: props.tables.other, pick: 'single' as const },
].filter(section => section.tables.length))

const picked = computed(() => new Set(selected.value))
const pickedIn = (section: Section) => section.tables.filter(t => picked.value.has(t.name)).length

function setTables(names: string[], on: boolean) {
  const next = new Set(selected.value)
  for (const name of names) {
    if (on) next.add(name)
    else next.delete(name)
  }
  selected.value = [...next]
}

const closed = reactive(new Set(['other']))
function toggle(id: string) {
  if (!closed.delete(id)) closed.add(id)
}

const filter = ref('')
// A dump of a multisite holds thousands of tables: more rows than a browser draws without a pause.
const SHOWN = 200
const found = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return query ? props.tables.other.filter(t => t.name.toLowerCase().includes(query)) : props.tables.other
})
const shown = (section: Section) => section.pick === 'single' ? found.value.slice(0, SHOWN) : section.tables
</script>

<template>
  <div class="flex flex-col gap-4">
    <p
      v-if="!sections.length"
      class="text-sm text-muted"
    >
      Knecht found no tables in this dump, so there is nothing to empty. You can still import it as it is.
    </p>
    <p
      v-else
      class="text-sm text-muted"
    >
      Select the tables Knecht empties before it saves the database. The tables stay, only their rows are removed.
    </p>
    <KAlertBanner
      v-if="!tables.complete"
      tone="warning"
      icon="i-lucide-triangle-alert"
    >
      Knecht could not read the dump to its end, so tables may be missing from this list.
    </KAlertBanner>
    <KAlertBanner
      v-if="sections.length && !tables.hasList"
      tone="neutral"
      icon="i-lucide-info"
    >
      Knecht has no table list for {{ stack ?? 'this stack' }}, so nothing is selected for you.
    </KAlertBanner>
    <section
      v-for="section in sections"
      :key="section.id"
    >
      <div class="flex min-h-7 items-center gap-2">
        <button
          type="button"
          class="grid size-5 flex-none cursor-pointer place-items-center rounded-sm text-dimmed transition-colors hover:text-default"
          :aria-expanded="!closed.has(section.id)"
          :aria-label="`Show or hide ${section.label}`"
          @click="toggle(section.id)"
        >
          <UIcon
            name="i-lucide-chevron-down"
            class="size-4 transition-transform"
            :class="closed.has(section.id) ? '-rotate-90' : ''"
          />
        </button>
        <UCheckbox
          v-if="section.pick === 'group'"
          :model-value="pickedIn(section) === section.tables.length ? true : pickedIn(section) ? 'indeterminate' : false"
          :label="section.label"
          @update:model-value="setTables(section.tables.map(t => t.name), $event === true)"
        />
        <span
          v-else
          class="flex items-center gap-2 text-sm font-medium text-default"
        >
          <UIcon
            v-if="section.pick === 'locked'"
            name="i-lucide-lock"
            class="size-4 text-dimmed"
          />
          {{ section.label }}
        </span>
        <span class="ms-auto flex-none text-xs tabular-nums text-muted">
          {{ section.pick === 'locked' ? 'always kept' : `${pickedIn(section)} of ${section.tables.length}` }}
        </span>
      </div>
      <div
        v-if="!closed.has(section.id)"
        class="ms-7 flex flex-col gap-1"
      >
        <p
          v-if="section.note"
          class="text-xs text-muted"
        >
          {{ section.note }}
        </p>
        <UInput
          v-if="section.pick === 'single'"
          v-model="filter"
          type="search"
          size="sm"
          icon="i-lucide-search"
          placeholder="Filter tables"
          aria-label="Filter tables"
          class="w-full"
        />
        <ul>
          <li
            v-for="table in shown(section)"
            :key="table.name"
            class="flex min-h-7 items-center gap-2"
          >
            <span
              v-if="section.pick === 'locked'"
              class="min-w-0 truncate text-sm text-default"
            >{{ table.name }}</span>
            <UCheckbox
              v-else
              :model-value="picked.has(table.name)"
              :label="table.name"
              class="min-w-0"
              :ui="{ label: 'font-normal' }"
              @update:model-value="setTables([table.name], $event === true)"
            />
            <span
              v-if="table.reason"
              class="min-w-0 truncate text-xs text-dimmed"
            >{{ table.reason }}</span>
            <span class="ms-auto flex-none text-xs tabular-nums text-muted">{{ formatBytes(table.bytes) }}</span>
          </li>
        </ul>
        <p
          v-if="section.pick === 'single' && found.length > SHOWN"
          class="text-xs text-muted"
        >
          And {{ found.length - SHOWN }} more. Filter the tables to find them.
        </p>
      </div>
    </section>
  </div>
</template>
