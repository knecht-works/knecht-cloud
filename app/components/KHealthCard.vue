<script setup lang="ts">
import { computed } from 'vue'
import type { CoreDependency, LifecycleStatus } from '#shared/utils/health'
import type { RunStatusMeta } from '~/utils/dashboard'
import { UIcon } from '#components'
import KStatusBadge from '~/components/KStatusBadge.vue'
import { useNow } from '~/composables/useNow'

const props = defineProps<{ dependency: CoreDependency }>()
const now = useNow()

const STATUS: Record<LifecycleStatus, RunStatusMeta> = {
  lts: { dot: 'primary', pulse: false, text: 'var(--text-primary)', label: 'LTS' },
  active: { dot: 'primary', pulse: false, text: 'var(--text-primary)', label: 'Supported' },
  security: { dot: 'orange', pulse: false, text: 'var(--accent-orange)', label: 'Security fixes only' },
  eol: { dot: 'error', pulse: false, text: 'var(--status-error)', label: 'End of life' },
}

const month = (date: string) => new Date(date).toLocaleDateString('en', { month: 'short', year: 'numeric' })
function left(date: string): string {
  const months = Math.round((new Date(date).getTime() - now.value) / (30.44 * 24 * 60 * 60 * 1000))
  if (months >= 24) return `${Math.floor(months / 12)} years left`
  return months === 1 ? '1 month left' : `${Math.max(months, 0)} months left`
}

const support = computed(() => {
  const d = props.dependency
  if (!d.status) return d.cycle ? null : 'No release data for this version'
  if (d.status === 'eol') return d.supportedUntil ? `No fixes since ${month(d.supportedUntil)}` : 'No fixes anymore'
  if (!d.supportedUntil) return 'No end date announced'
  return d.status !== 'security' && d.activeUntil && d.activeUntil !== d.supportedUntil
    ? `Bug fixes until ${month(d.activeUntil)}, security fixes until ${month(d.supportedUntil)}`
    : `Security fixes until ${month(d.supportedUntil)}`
})
const remaining = computed(() => props.dependency.status && props.dependency.status !== 'eol' && props.dependency.supportedUntil ? left(props.dependency.supportedUntil) : null)
const YEAR = 365.25 * 24 * 60 * 60 * 1000
const SEGMENTS = 6
const years = computed(() => {
  const d = props.dependency
  if (!d.status || !d.supportedUntil) return null
  return Math.max(0, (new Date(d.supportedUntil).getTime() - now.value) / YEAR)
})
const fill = (i: number) => Math.min(1, Math.max(0, years.value! - (i - 1))) * 100

const newer = computed(() => {
  const d = props.dependency
  const parts = [d.latest && d.latest !== d.version ? `Latest ${d.latest}` : null, d.newestCycle && d.cycle && !d.newestCycle.startsWith(d.cycle) ? `Newest ${d.newestCycle}` : null]
  return parts.filter(Boolean).join(' · ')
})
</script>

<template>
  <div class="flex flex-col px-4.5 py-4">
    <div class="flex min-w-0 items-center gap-2">
      <span class="truncate text-sm font-semibold text-highlighted">{{ dependency.label }} {{ dependency.version }}</span>
      <a
        v-if="dependency.source"
        :href="dependency.source"
        target="_blank"
        rel="noopener"
        :aria-label="`${dependency.label} lifecycle on endoflife.date`"
        title="Source: endoflife.date"
        class="flex-none text-dimmed transition-colors hover:text-toned"
      >
        <UIcon
          name="i-lucide-arrow-up-right"
          class="block size-3.5"
        />
      </a>
      <KStatusBadge
        v-if="dependency.status"
        class="ml-auto"
        :meta="STATUS[dependency.status]"
      />
    </div>
    <div
      v-if="years !== null"
      role="img"
      :aria-label="remaining ?? 'No support left'"
      :title="remaining ?? undefined"
      class="mt-3 flex max-w-xs gap-1"
    >
      <span
        v-for="i in SEGMENTS"
        :key="i"
        class="h-1.5 flex-1 overflow-hidden rounded-xs bg-elevated"
      >
        <span
          class="block h-full"
          :style="{ width: `${fill(i)}%`, background: STATUS[dependency.status!].text }"
        />
      </span>
    </div>
    <p class="mt-3 max-w-xs text-xs">
      <span
        v-if="support"
        class="text-toned"
      >{{ support }}</span>
      <span
        v-if="newer"
        class="text-dimmed"
      ><template v-if="support"> · </template>{{ newer }}</span>
    </p>
  </div>
</template>
