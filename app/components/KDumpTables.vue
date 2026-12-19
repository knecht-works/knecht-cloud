<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { formatBytes } from '#shared/utils/bytes'
import { DUMP_TABLE_GROUPS, type DumpTable, type DumpTables } from '#shared/utils/dump-tables'
import KAlertBanner from '~/components/KAlertBanner.vue'
import { UCheckbox, UIcon, UInput } from '#components'

const props = defineProps<{ tables: DumpTables }>()
const selected = defineModel<string[]>('selected', { required: true })

interface Section {
  id: string
  label: string
  tables: DumpTable[]
  // 'group' is picked as a whole, 'single' only table by table, 'locked' never.
  pick: 'group' | 'single' | 'locked'
}

const sections = computed((): Section[] => [
  ...props.tables.groups.map(group => ({
    id: group.id,
    label: DUMP_TABLE_GROUPS.find(g => g.id === group.id)!.label,
    tables: group.tables,
    pick: 'group' as const,
  })),
  { id: 'accounts', label: 'Accounts', tables: props.tables.accounts, pick: 'locked' as const },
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

const closed = reactive(new Set(['accounts', 'other']))
function toggle(id: string) {
  if (!closed.delete(id)) closed.add(id)
}

const filter = ref('')
// A dump of a multisite holds thousands of tables: more rows than a browser draws without a pause.
const SHOWN = 200
const totalTables = computed(() => sections.value.reduce((sum, section) => sum + section.tables.length, 0))
const query = computed(() => filter.value.trim().toLowerCase())
const visibleSections = computed(() => {
  if (!query.value) return sections.value
  return sections.value
    .map(section => ({ ...section, tables: section.tables.filter(t => t.name.toLowerCase().includes(query.value)) }))
    .filter(section => section.tables.length)
})
const isOpen = (section: Section) => !!query.value || !closed.has(section.id)
const shown = (section: Section) => section.pick === 'single' ? section.tables.slice(0, SHOWN) : section.tables
</script>

<template>
  <div class="flex flex-col gap-4">
    <p
      v-if="!sections.length"
      class="text-sm text-muted"
    >
      No tables found in this dump.
    </p>
    <KAlertBanner
      v-if="!tables.complete"
      tone="warning"
      icon="i-lucide-triangle-alert"
    >
      The dump could not be read to its end. Tables may be missing.
    </KAlertBanner>
    <UInput
      v-if="totalTables > 15"
      v-model="filter"
      type="search"
      size="sm"
      icon="i-lucide-search"
      placeholder="Filter tables"
      aria-label="Filter tables"
      class="w-full"
    />
    <p
      v-if="query && !visibleSections.length"
      class="text-sm text-muted"
    >
      No tables match "{{ filter.trim() }}".
    </p>
    <section
      v-for="section in visibleSections"
      :key="section.id"
    >
      <div class="flex min-h-7 items-center gap-2">
        <button
          type="button"
          class="flex flex-none cursor-pointer items-center gap-2 rounded-sm text-dimmed transition-colors hover:text-default"
          :aria-expanded="isOpen(section)"
          :aria-label="section.pick === 'group' ? `Show or hide ${section.label}` : undefined"
          @click="toggle(section.id)"
        >
          <span class="grid size-5 place-items-center">
            <UIcon
              name="i-lucide-chevron-down"
              class="size-4 transition-transform"
              :class="isOpen(section) ? '' : '-rotate-90'"
            />
          </span>
          <span
            v-if="section.pick !== 'group'"
            class="flex items-center gap-2 text-sm font-medium text-default"
          >
            {{ section.label }}
          </span>
        </button>
        <UCheckbox
          v-if="section.pick === 'group'"
          :model-value="pickedIn(section) === section.tables.length ? true : pickedIn(section) ? 'indeterminate' : false"
          :label="section.label"
          @update:model-value="setTables(section.tables.map(t => t.name), $event === true)"
        />
        <span
          v-if="section.pick === 'locked'"
          class="ms-auto flex flex-none"
          title="Always kept"
        >
          <UIcon
            name="i-lucide-lock"
            class="size-4 text-dimmed"
          />
          <span class="sr-only">Always kept</span>
        </span>
        <span
          v-else
          class="ms-auto flex-none text-xs tabular-nums text-muted"
        >
          {{ pickedIn(section) }} of {{ section.tables.length }}
        </span>
      </div>
      <div
        v-if="isOpen(section)"
        class="ms-13 flex flex-col gap-1"
      >
        <ul>
          <li
            v-for="table in shown(section)"
            :key="table.name"
            class="flex min-h-7 items-center gap-2"
            :title="table.reason"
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
            <span class="ms-auto flex-none text-xs tabular-nums text-muted">{{ formatBytes(table.bytes) }}</span>
          </li>
        </ul>
        <p
          v-if="section.pick === 'single' && section.tables.length > SHOWN"
          class="text-xs text-muted"
        >
          {{ section.tables.length - SHOWN }} more. Filter to find them.
        </p>
      </div>
    </section>
  </div>
</template>
