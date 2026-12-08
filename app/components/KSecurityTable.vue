<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { ProjectAction, ProjectIssue, Severity } from '@knecht-works/bote'
import { UButton, UIcon } from '#components'
import { matchesFilters, uniqueOptions, type FilterCondition, type FilterFields } from '#shared/utils/filter'
import { actionKey, isAlert, type AlertSeverity, type SecurityPlanView } from '#shared/utils/security'
import KFilterBuilder from '~/components/KFilterBuilder.vue'
import KFilterChips from '~/components/KFilterChips.vue'
import KSecurityIssueList from '~/components/KSecurityIssueList.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import { severityMeta } from '~/utils/dashboard'

const props = defineProps<{
  plan: SecurityPlanView
  minSeverity: AlertSeverity
}>()

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'unknown', 'moderate', 'low']

const FILTER_FIELDS = {
  severity: { label: 'Severity', ops: ['is', 'is not'], multi: true },
  update: { label: 'Update', ops: ['is', 'is not'] },
  manager: { label: 'Package manager', ops: ['is', 'is not'] },
} as const satisfies FilterFields

const filterOptions = computed(() => ({
  severity: SEVERITY_ORDER.filter(s => s !== 'unknown' || props.plan.issues.some(i => i.severity === 'unknown')).map(s => ({ value: s, label: severityMeta(s).label })),
  update: [{ value: 'available', label: 'Available' }, { value: 'none', label: 'Not available' }],
  manager: uniqueOptions(props.plan.actions.map(a => a.manager)),
}))

// Starts on what the security banner counts, so both show the same number.
const alertSeverities = () => filterOptions.value.severity.map(o => o.value).filter(s => isAlert(s, props.minSeverity)).join(',')
const filters = ref<FilterCondition[]>([{ field: 'severity', op: 'is', value: alertSeverities() }])
const severityFilters = computed(() => filters.value.filter(c => c.field === 'severity'))
const otherFilters = computed(() => filters.value.filter(c => c.field !== 'severity'))
const severityShown = (severity: Severity) => matchesFilters({ severity }, severityFilters.value, FILTER_FIELDS)

interface Row {
  key: string
  name: string
  installed: string
  target: string | null
  note: string
  managers: string[]
  packages: string[]
  issues: ProjectIssue[]
  stayOpen: ProjectIssue[]
}

const issuesById = computed(() => new Map(props.plan.issues.map(i => [i.id, i])))
const issuesOf = (ids: string[]) => [...new Set(ids)].flatMap(id => issuesById.value.get(id) ?? [])

// Packages of one vendor that move from the same version to the same version are one update, like typo3/cms-*.
const updates = computed<Row[]>(() => {
  const closable = new Set(props.plan.closable)
  const groups = new Map<string, ProjectAction[]>()
  for (const a of props.plan.actions.filter(a => a.kind === 'update' || a.kind === 'refresh')) {
    const key = `${a.package.split('/')[0]}|${a.installed}|${a.target}`
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  return [...groups.values()].map((list) => {
    const first = list[0]!
    const packages = list.map(a => a.package)
    const constraint = list.find(a => a.constraint)?.constraint
    const brings = [...new Set(list.flatMap(a => a.brings?.map(b => b.package) ?? []))].filter(p => !packages.includes(p))
    const stayOpen = issuesOf(list.flatMap(a => a.open))
    return {
      key: actionKey(first),
      name: packages.length > 3 ? `${first.package.split('/')[0]}/*` : packages.join(', '),
      installed: first.installed,
      target: first.target,
      note: [
        stayOpen.length ? `${stayOpen.length} stay open` : '',
        constraint ? `raise "${constraint}" in ${first.manager === 'composer' ? 'composer.json' : 'package.json'}` : '',
        packages.length > 3 ? `${packages.length} packages` : '',
        brings.length ? `also updates ${brings.join(', ')}` : '',
      ].filter(Boolean).join(' · '),
      managers: [...new Set(list.map(a => a.manager))],
      packages,
      issues: issuesOf(list.flatMap(a => a.closes)).filter(i => closable.has(i.id)),
      stayOpen,
    }
  })
})
const updateHint = computed(() => props.plan.actions.some(a => a.kind === 'refresh' && a.manager === 'yarn')
  ? 'Remove these packages and the ones requiring them from yarn.lock, then run yarn install.'
  : null)

function why(a: ProjectAction): string {
  switch (a.kind) {
    case 'blocked': return a.blockedBy ? `Held back: ${a.blockedBy.package} ${a.blockedBy.version} needs ${a.blockedBy.on} ${a.blockedBy.constraint}` : 'Held back'
    case 'unresolved': return 'Needs a manual look'
    case 'unfixed': return 'No fixed release yet'
    default: return `Updating to ${a.target} does not fix it`
  }
}

const notFixable = computed<Row[]>(() => {
  const closable = new Set(props.plan.closable)
  const groups = new Map<string, { causes: ProjectAction[], issues: ProjectIssue[] }>()
  for (const i of props.plan.issues) {
    if (closable.has(i.id)) continue
    const causes = props.plan.actions.filter(a => a.closes.includes(i.id) || a.open.includes(i.id))
    const key = causes.map(actionKey).join('|')
    const group = groups.get(key) ?? { causes, issues: [] }
    group.issues.push(i)
    groups.set(key, group)
  }
  return [...groups].map(([key, g]) => ({
    key: `stay:${key}`,
    name: [...new Set(g.causes.map(c => c.package))].join(', ') || 'Unknown package',
    installed: [...new Set(g.causes.map(c => c.installed))].join(', '),
    target: null,
    note: [...new Set(g.causes.map(why))].join(' · '),
    managers: [...new Set(g.causes.map(c => c.manager))],
    packages: [],
    issues: g.issues,
    stayOpen: [],
  }))
})

type SortKey = 'name' | 'severity' | 'issues'
const sort = ref<{ key: SortKey, asc: boolean }>({ key: 'severity', asc: false })
function sortBy(key: SortKey) {
  sort.value = sort.value.key === key ? { key, asc: !sort.value.asc } : { key, asc: key === 'name' }
}
function sortIcon(key: SortKey) {
  if (sort.value.key !== key) return 'i-lucide-chevrons-up-down'
  return sort.value.asc ? 'i-lucide-arrow-up' : 'i-lucide-arrow-down'
}

const bySeverity = (list: ProjectIssue[]) => list.toSorted((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))

const candidates = computed(() => [...updates.value, ...notFixable.value]
  .filter(r => matchesFilters({ update: r.target ? 'available' : 'none', manager: r.managers }, otherFilters.value, FILTER_FIELDS)))

const rows = computed(() => {
  const count = (list: ProjectIssue[], severity: Severity) => list.filter(i => i.severity === severity).length
  const severity = (a: ProjectIssue[], b: ProjectIssue[]) => {
    for (const s of SEVERITY_ORDER) {
      const diff = count(a, s) - count(b, s)
      if (diff) return diff
    }
    return 0
  }
  const sign = sort.value.asc ? 1 : -1
  return candidates.value
    .map((r) => {
      const shown = bySeverity(r.issues.filter(i => severityShown(i.severity)))
      const top = shown[0]?.severity
      return {
        ...r,
        shown,
        top,
        topCount: top ? count(shown, top) : 0,
        hidden: r.issues.length - shown.length,
        stayOpenShown: r.stayOpen.filter(i => severityShown(i.severity)),
      }
    })
    .filter(r => r.shown.length)
    .sort((a, b) => sign * (sort.value.key === 'name'
      ? a.name.localeCompare(b.name)
      : sort.value.key === 'issues'
        ? a.shown.length - b.shown.length || severity(a.shown, b.shown)
        : severity(a.shown, b.shown)))
})

const emit = defineEmits<{ shown: [issues: ProjectIssue[]] }>()
watch(rows, list => emit('shown', [...new Set(list.flatMap(r => r.shown))]), { immediate: true })

function isolateSeverity(severity: Severity) {
  const isolated = filterOptions.value.severity.every(o => severityShown(o.value) === (o.value === severity))
  filters.value = [{ field: 'severity', op: 'is', value: isolated ? alertSeverities() : severity }, ...otherFilters.value]
}
defineExpose({ isolateSeverity })

const open = ref(new Set<string>())
function toggle(key: string) {
  const next = new Set(open.value)
  if (!next.delete(key)) next.add(key)
  open.value = next
}

const GRID = 'grid grid-cols-[minmax(0,1fr)_auto_2.5rem_1rem] items-center gap-x-3 @lg:grid-cols-[minmax(0,1fr)_8.5rem_2.5rem_1rem] @3xl:grid-cols-[minmax(0,1fr)_10rem_13rem_3rem_1rem] @3xl:gap-x-6'
</script>

<template>
  <div class="@container min-w-0">
    <div class="mb-4 flex flex-wrap items-start gap-2">
      <KFilterBuilder
        v-model="filters"
        :fields="FILTER_FIELDS"
        :options="filterOptions"
      />
      <KFilterChips
        v-model="filters"
        :fields="FILTER_FIELDS"
        :options="filterOptions"
        class="min-h-8 min-w-0 flex-[1_1_12rem]"
      />
      <div class="flex h-8 flex-none items-center gap-3">
        <slot name="actions" />
      </div>
    </div>

    <p
      v-if="updateHint"
      class="mb-3 text-xs text-dimmed"
    >
      {{ updateHint }}
    </p>

    <div class="k-card overflow-clip">
      <div
        class="sticky top-0 z-10 border-b border-default bg-default px-4.5 py-2.5 text-xs text-dimmed"
        :class="GRID"
      >
        <button
          v-for="column in (['name', 'severity'] as const)"
          :key="column"
          type="button"
          class="flex cursor-pointer items-center gap-1 justify-self-start transition-colors hover:text-highlighted"
          @click="sortBy(column)"
        >
          {{ column === 'name' ? 'Package' : 'Severity' }}
          <UIcon
            :name="sortIcon(column)"
            class="size-3"
            :class="sort.key === column ? 'text-highlighted' : ''"
          />
        </button>
        <span class="hidden @3xl:block">Update</span>
        <button
          type="button"
          class="flex cursor-pointer items-center gap-1 justify-self-end transition-colors hover:text-highlighted"
          @click="sortBy('issues')"
        >
          Issues
          <UIcon
            :name="sortIcon('issues')"
            class="size-3"
            :class="sort.key === 'issues' ? 'text-highlighted' : ''"
          />
        </button>
        <span />
      </div>

      <div
        v-if="!rows.length"
        class="flex flex-col items-center gap-3 px-5 py-14 text-center"
      >
        <UIcon
          name="i-lucide-shield-check"
          class="size-7 text-primary"
        />
        <p class="text-sm text-muted">
          No issues match.
        </p>
        <UButton
          label="Clear filters"
          color="neutral"
          variant="subtle"
          size="sm"
          @click="filters = []"
        />
      </div>

      <div
        v-for="r in rows"
        :key="r.key"
        class="border-b border-muted last:border-b-0"
      >
        <button
          type="button"
          :aria-expanded="open.has(r.key)"
          class="group w-full cursor-pointer px-4.5 py-3.5 text-left transition-colors hover:bg-elevated"
          :class="GRID"
          @click="toggle(r.key)"
        >
          <span class="min-w-0">
            <span class="flex min-w-0 items-baseline gap-2">
              <span class="truncate text-sm font-medium text-highlighted">{{ r.name }}</span>
              <span
                v-if="!r.target"
                class="flex-none text-xs text-dimmed"
              >{{ r.installed }}</span>
            </span>
            <span class="mt-0.5 block truncate text-xs text-dimmed">{{ r.shown[0]!.title }}<template v-if="r.shown.length > 1"> and {{ r.shown.length - 1 }} more</template></span>
          </span>
          <span class="flex items-center gap-2">
            <KStatusBadge :meta="{ ...severityMeta(r.top!), label: `${r.topCount > 1 ? `${r.topCount} ` : ''}${severityMeta(r.top!).label}` }" />
            <span
              v-if="r.shown.length > r.topCount"
              class="text-xs text-dimmed"
            >+{{ r.shown.length - r.topCount }}</span>
          </span>
          <span class="hidden min-w-0 @3xl:block">
            <span
              v-if="r.target"
              class="block truncate text-sm text-default"
            >{{ r.installed }} → {{ r.target }}</span>
            <KStatusBadge
              v-else
              class="w-fit"
              :meta="{ dot: 'neutral', pulse: false, text: '', label: 'Not fixable' }"
            />
            <span
              v-if="r.note"
              class="mt-0.5 block truncate text-xs text-dimmed"
              :title="r.note"
            >{{ r.note }}</span>
          </span>
          <span class="text-right text-sm tabular-nums text-default">{{ r.shown.length }}</span>
          <UIcon
            name="i-lucide-chevron-down"
            class="size-4 text-dimmed transition-transform group-hover:text-highlighted"
            :class="open.has(r.key) ? 'rotate-180' : ''"
          />
        </button>
        <div
          v-if="open.has(r.key)"
          class="border-t border-muted bg-base px-2 py-2"
        >
          <p
            v-if="r.packages.length > 3"
            class="px-2.5 py-1.5 text-xs text-dimmed"
          >
            {{ r.packages.join(', ') }}
          </p>
          <p class="px-2.5 py-1.5 text-xs text-dimmed @3xl:hidden">
            {{ [r.target ? `${r.installed} → ${r.target}` : 'Not fixable', r.note].filter(Boolean).join(' · ') }}
          </p>
          <KSecurityIssueList
            :issues="[...r.shown, ...r.stayOpenShown]"
            :faded="r.stayOpenShown.map(i => i.id)"
          />
          <p
            v-if="r.hidden"
            class="px-2.5 py-1.5 text-xs text-dimmed"
          >
            {{ r.hidden }} more {{ r.hidden === 1 ? 'issue' : 'issues' }} outside this filter.
          </p>
        </div>
      </div>
    </div>
  </div>
</template>
