<script setup lang="ts">
import { matchesFilters, uniqueOptions, type FilterFields } from '#shared/utils/filter'
import { TRACKER_IDS } from '#shared/utils/integrations'
import { useProjects, useProjectActivity } from '~/composables/useProjects'
import { useRunStatsBy } from '~/composables/useRuns'
import { useSessions } from '~/composables/useSessions'
import { computed, ref } from 'vue'
import { isActiveStatus } from '#shared/utils/run'
import { NEEDS_ANSWER_META, SETUP_OPEN_META, frameworkMeta } from '~/utils/dashboard'
import { projectBadgeMeta, sessionRun } from '~/utils/session'
import { integrationUi } from '~/utils/integrations'
import { useFilterPreference, useQueryPreference, oneOf } from '~/composables/useQueryPreference'
import KTopBar from '~/components/KTopBar.vue'
import KListToolbar from '~/components/KListToolbar.vue'
import KProjectRow from '~/components/KProjectRow.vue'
import KProjectCard from '~/components/KProjectCard.vue'
import KProjectSetupModal from '~/components/KProjectSetupModal.vue'
import { UButton, UTooltip, UIcon } from '#components'

const { data: projects } = await useProjects()
const { data: sessions } = useSessions()

const sessionsByProject = computed(() => Map.groupBy(sessions.value, s => s.projectId))
const statusByProject = computed(() => new Map([...sessionsByProject.value].map(([id, own]) => [id, projectBadgeMeta(own)])))

// An unfinished setup says more than the run that tests it, but not more than the question it waits on.
function projectStatus(p: { id: number, setup: unknown }) {
  const status = statusByProject.value.get(p.id)
  return p.setup && status !== NEEDS_ANSWER_META ? SETUP_OPEN_META : status
}

const { data: activity } = useProjectActivity()

const statsByProject = useRunStatsBy('projectId')

const activityByProject = computed(() => new Map((activity.value ?? []).map(a => [a.projectId, a])))

const FILTER_FIELDS: FilterFields = {
  stack: { label: 'Stack', ops: ['is', 'is not'] },
  version: { label: 'Version', ops: ['=', '<', '>'], input: 'version' },
  state: { label: 'State', ops: ['is', 'is not'] },
  tracker: { label: 'Linked tracker', ops: ['is'] },
}

function facts(p: NonNullable<typeof projects.value>[number]) {
  return {
    stack: frameworkMeta(p.framework).label,
    version: p.frameworkVersion,
    state: projectStatus(p)?.label ?? null,
    tracker: Object.keys(p.links ?? {}),
  }
}

const filterOptions = computed(() => {
  const all = (projects.value ?? []).map(facts)
  return {
    stack: uniqueOptions(all.map(f => f.stack)),
    state: uniqueOptions(all.flatMap(f => f.state ?? [])),
    tracker: TRACKER_IDS.map(id => ({ value: id, label: integrationUi(id).label })),
  }
})

const filters = useFilterPreference('knecht-projects-filters', FILTER_FIELDS)

type SortKey = 'created' | 'activity' | 'attention' | 'runs' | 'name'

const SORT_OPTIONS: { value: SortKey, label: string }[] = [
  { value: 'created', label: 'Date created' },
  { value: 'activity', label: 'Last activity' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'runs', label: 'Most runs (14d)' },
  { value: 'name', label: 'Name' },
]

const sort = useQueryPreference('sort', {
  cookie: 'knecht-projects-sort',
  default: (): SortKey => 'created',
  parse: oneOf(SORT_OPTIONS.map(o => o.value)),
  serialize: value => value,
})

function lastActivity(id: number) {
  const at = activityByProject.value.get(id)?.lastActivityAt
  return at ? new Date(at).getTime() : 0
}

function attentionRank(id: number) {
  if (statusByProject.value.get(id) === NEEDS_ANSWER_META) return -1
  const latest = sessionsByProject.value.get(id)?.[0]
  const status = latest && sessionRun(latest).status
  if (status === 'failed') return 0
  if (isActiveStatus(status) || latest?.envTransition) return 1
  if (activityByProject.value.get(id)?.live) return 2
  return 3
}

const filtered = computed(() => {
  const list = (projects.value ?? []).filter(p => matchesFilters(facts(p), filters.value))
  const byActivity = (a: { id: number }, b: { id: number }) => lastActivity(b.id) - lastActivity(a.id)
  const compare: Record<SortKey, (a: (typeof list)[number], b: (typeof list)[number]) => number> = {
    created: (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    activity: byActivity,
    attention: (a, b) => attentionRank(a.id) - attentionRank(b.id) || byActivity(a, b),
    runs: (a, b) => (statsByProject.value.get(b.id)?.total ?? 0) - (statsByProject.value.get(a.id)?.total ?? 0) || byActivity(a, b),
    name: (a, b) => a.name.localeCompare(b.name),
  }
  return list.toSorted(compare[sort.value] ?? byActivity)
})

const view = useQueryPreference('view', {
  cookie: 'knecht-projects-view',
  default: (): 'grid' | 'list' => 'grid',
  parse: oneOf(['grid', 'list'] as const),
  serialize: value => value,
})

const open = ref(false)
</script>

<template>
  <div>
    <KTopBar title="Projects">
      <template #actions>
        <UTooltip text="Connect a GitHub repo">
          <UButton
            size="lg"
            label="New project"
            color="primary"
            @click="() => { open = true }"
          />
        </UTooltip>
      </template>
    </KTopBar>

    <KListToolbar
      v-model:sort="sort"
      v-model:filters="filters"
      v-model:view="view"
      :sort-options="SORT_OPTIONS"
      :fields="FILTER_FIELDS"
      :options="filterOptions"
      class="mb-4.5"
    />

    <div
      v-if="view === 'list'"
      class="flex flex-col gap-3"
    >
      <KProjectRow
        v-for="p in filtered"
        :id="p.id"
        :key="p.id"
        :full-name="p.fullName"
        :private="p.private"
        :framework="p.framework"
        :framework-version="p.frameworkVersion"
        :favicon="p.favicon"
        :status="projectStatus(p)"
        :stats="statsByProject.get(p.id) ?? null"
        :activity="activityByProject.get(p.id) ?? null"
        :links="p.links"
        :security="p.security"
        :repo-provider="p.repoProvider"
      />

      <button
        type="button"
        class="k-dashed flex items-center gap-3 rounded-lg bg-default px-5 py-3.5 text-left cursor-pointer"
        @click="open = true"
      >
        <span class="grid size-[34px] place-items-center rounded-lg border border-accented bg-elevated text-primary">
          <UIcon
            name="i-lucide-plus"
            class="size-4"
          />
        </span>
        <div>
          <div class="text-sm font-medium text-highlighted">
            Connect a new project
          </div>
          <div class="text-sm text-muted">
            A GitHub repo
          </div>
        </div>
      </button>
    </div>

    <div
      v-else
      class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
    >
      <KProjectCard
        v-for="p in filtered"
        :id="p.id"
        :key="p.id"
        :full-name="p.fullName"
        :private="p.private"
        :framework="p.framework"
        :framework-version="p.frameworkVersion"
        :favicon="p.favicon"
        :status="projectStatus(p)"
        :stats="statsByProject.get(p.id) ?? null"
        :activity="activityByProject.get(p.id) ?? null"
        :links="p.links"
        :security="p.security"
        :repo-provider="p.repoProvider"
      />

      <button
        type="button"
        class="k-dashed flex h-full flex-col items-center justify-center gap-3.5 rounded-lg bg-default p-6 text-center cursor-pointer"
        @click="open = true"
      >
        <span class="grid size-12 place-items-center rounded-xl border border-accented bg-elevated text-primary">
          <UIcon
            name="i-lucide-plus"
            class="size-6"
          />
        </span>
        <div>
          <div class="text-sm font-medium text-highlighted">
            Connect a new project
          </div>
          <div class="mx-auto max-w-50 text-sm text-muted">
            A GitHub repo
          </div>
        </div>
      </button>
    </div>

    <KProjectSetupModal v-model:open="open" />
  </div>
</template>
