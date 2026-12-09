<script setup lang="ts">
import { runWorkspacePath, sessionWorkspacePath } from '#shared/utils/routes'
import { computeRunStats } from '#shared/utils/run-stats'
import { useNow } from '~/composables/useNow'
import { useRuns, useRunStats } from '~/composables/useRuns'
import { computed, onMounted, ref } from 'vue'
import { formatDuration, groupRunsBySession, runDuration, RUN_STATUS_META, sessionObjectMeta, sessionStatusMeta, sessionTitle, timeAgo } from '~/utils/dashboard'
import { NuxtLink, UIcon } from '#components'
import KTopBar from '~/components/KTopBar.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KMetric from '~/components/KMetric.vue'
import KProgressRing from '~/components/KProgressRing.vue'
import KRunSparkline from '~/components/KRunSparkline.vue'
import KSparkline from '~/components/KSparkline.vue'
import KStatusBadge from '~/components/KStatusBadge.vue'
import KTable from '~/components/KTable.vue'
import KTableRow from '~/components/KTableRow.vue'

const { data: runs } = await useRuns()

const { data: statsRuns } = useRunStats()
// Stats bucket by the viewer's local days, which the server can't know, so they wait for hydration.
const hydrated = ref(false)
onMounted(() => {
  hydrated.value = true
})
const stats = computed(() => hydrated.value ? computeRunStats(statsRuns.value ?? [], new Date()) : computeRunStats([], new Date(0)))

function deltaColor(delta: number, higherIsBetter: boolean) {
  return (delta > 0) === higherIsBetter ? 'var(--primary)' : 'var(--status-error)'
}

const rateDelta = computed(() => {
  const d = stats.value.rate.delta
  return d ? { text: `${d > 0 ? '+' : ''}${d}`, color: deltaColor(d, true) } : null
})

const durationDelta = computed(() => {
  const d = stats.value.duration.delta
  return d ? { text: `${d > 0 ? '+' : '-'}${formatDuration(Math.abs(d))}`, color: deltaColor(d, false) } : null
})

const SPARKLINE = 'h-9 min-w-0 flex-1 max-w-44'

const now = useNow()

const COLUMNS = [
  { key: 'name', label: 'Session', sortable: true, ascFirst: true },
  { key: 'project', label: 'Project', sortable: true, ascFirst: true, class: 'hidden @3xl:block' },
  { key: 'status', label: 'Status', sortable: true, ascFirst: true },
  { key: 'last', label: 'Last run', sortable: true, end: true, class: 'hidden @lg:block' },
  { key: 'toggle' },
]
const GRID = 'grid grid-cols-[minmax(0,1fr)_6.5rem_1rem] items-center gap-x-3 @lg:grid-cols-[minmax(0,1fr)_6.5rem_4.5rem_1rem] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_6.5rem_4.5rem_1rem] @3xl:gap-x-6'

const sort = ref({ key: 'last', asc: false })

// The API lists runs newest first, so the position of a session is its recency.
const rows = computed(() => {
  const sign = sort.value.asc ? 1 : -1
  return groupRunsBySession(runs.value ?? [])
    .map((group, index) => {
      const latest = group.runs[0]!
      const title = sessionTitle(group)
      const label = latest.title ?? latest.workflow
      return {
        group,
        index,
        latest,
        title,
        status: sessionStatusMeta(group.runs),
        detail: [`${group.runs.length} ${group.runs.length === 1 ? 'run' : 'runs'}`, label === title ? '' : label].filter(Boolean).join(' · '),
        objects: group.objects.map(o => ({ ...o, meta: sessionObjectMeta(o.integration, o.kind) })),
      }
    })
    .sort((a, b) => {
      const order = sort.value.key === 'name'
        ? a.title.localeCompare(b.title)
        : sort.value.key === 'project'
          ? a.latest.project.localeCompare(b.latest.project)
          : sort.value.key === 'status'
            ? a.status.label.localeCompare(b.status.label)
            : b.index - a.index
      return sign * order || a.index - b.index
    })
})

const open = ref(new Set<number>())
function toggle(sessionId: number) {
  const next = new Set(open.value)
  if (!next.delete(sessionId)) next.add(sessionId)
  open.value = next
}
</script>

<template>
  <div>
    <KTopBar title="Sessions" />

    <div class="@container relative mb-5.5">
      <span class="absolute bottom-full right-0 mb-2 text-xs tabular-nums text-dimmed">
        Last 14 days
      </span>
      <div class="grid grid-cols-1 gap-4 @xl:grid-cols-2 @5xl:grid-cols-4">
        <KMetric
          :value="String(stats.total)"
          label="Runs"
        >
          <KRunSparkline
            :stats="stats"
            :class="SPARKLINE"
          />
        </KMetric>
        <KMetric
          :value="stats.rate.value === null ? '-' : `${stats.rate.value}%`"
          label="Success rate"
          :delta="rateDelta?.text"
          :delta-color="rateDelta?.color"
        >
          <KSparkline
            :values="stats.rate.series"
            :class="[SPARKLINE, (stats.rate.value ?? 100) < 80 ? 'text-error' : 'text-primary']"
          />
        </KMetric>
        <KMetric
          :value="stats.duration.value === null ? '-' : formatDuration(stats.duration.value)"
          label="Median duration"
          :delta="durationDelta?.text"
          :delta-color="durationDelta?.color"
        >
          <KSparkline
            :values="stats.duration.series"
            :class="[SPARKLINE, 'text-primary']"
          />
        </KMetric>
        <KMetric
          :value="stats.triggered === null ? '-' : `${stats.triggered}%`"
          label="Started by trigger"
        >
          <KProgressRing
            v-if="stats.triggered !== null"
            :value="stats.triggered / 100"
            :size="44"
          />
        </KMetric>
      </div>
    </div>

    <KEmptyState
      v-if="!runs.length"
      icon="i-lucide-play"
      class="k-card"
    >
      No runs yet. A run is one execution of a workflow against a project. Start a workflow from a
      project, a workflow, or a trigger, and it shows up here.
    </KEmptyState>

    <div
      v-else
      class="@container min-w-0"
    >
      <KTable
        v-model:sort="sort"
        :columns="COLUMNS"
        :grid="GRID"
      >
        <KTableRow
          v-for="r in rows"
          :key="r.group.sessionId"
          :grid="GRID"
          :open="open.has(r.group.sessionId)"
          :to="sessionWorkspacePath(r.latest.projectId, r.group.sessionId)"
          :label="`Open session ${r.title}`"
          @toggle="toggle(r.group.sessionId)"
        >
          <span class="min-w-0">
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate text-sm font-medium text-highlighted">{{ r.title }}</span>
              <component
                :is="o.url ? 'a' : 'span'"
                v-for="o in r.objects"
                :key="`${o.integration}:${o.kind}:${o.key}`"
                :href="o.url ?? undefined"
                :target="o.url ? '_blank' : undefined"
                class="relative z-1 flex flex-none items-center gap-1 text-xs tabular-nums text-dimmed transition-colors"
                :class="o.url ? 'hover:text-muted' : ''"
              >
                <UIcon
                  :name="o.meta.icon"
                  class="size-3"
                  :style="{ color: o.closed ? 'var(--text-dimmed)' : o.meta.color }"
                />
                {{ o.kind === 'pull_request' ? 'PR ' : '' }}{{ o.meta.prefix }}{{ o.key }}
              </component>
            </span>
            <span class="mt-0.5 block truncate text-xs text-dimmed"><span class="@3xl:hidden">{{ r.latest.project }} · </span>{{ r.detail }}</span>
          </span>
          <NuxtLink
            :to="`/projects/${r.latest.projectId}`"
            class="relative z-1 hidden max-w-full justify-self-start truncate text-sm text-default transition-colors hover:text-highlighted @3xl:block"
          >
            {{ r.latest.project }}
          </NuxtLink>
          <KStatusBadge
            class="w-fit"
            :meta="r.status"
          />
          <span class="hidden text-right text-sm tabular-nums text-muted @lg:block">{{ timeAgo(r.latest.createdAt) }}</span>
          <template #expanded>
            <NuxtLink
              v-for="run in r.group.runs"
              :key="run.id"
              :to="runWorkspacePath(run.projectId, run.id)"
              class="rounded-md px-2.5 py-2 transition-colors hover:bg-elevated"
              :class="GRID"
            >
              <span class="flex min-w-0 items-baseline gap-2">
                <span class="truncate text-sm text-default">{{ run.title ?? run.workflow }}</span>
                <span class="flex-none text-xs tabular-nums text-dimmed">{{ [`#${run.id}`, runDuration(run.startedAt, run.finishedAt, now)].filter(Boolean).join(' · ') }}</span>
              </span>
              <span class="hidden @3xl:block" />
              <KStatusBadge
                class="w-fit"
                :meta="RUN_STATUS_META[run.status]"
              />
              <span class="hidden text-right text-xs tabular-nums text-dimmed @lg:block">{{ timeAgo(run.startedAt ?? run.createdAt) }}</span>
            </NuxtLink>
          </template>
        </KTableRow>
      </KTable>
    </div>
  </div>
</template>
