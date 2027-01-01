<script setup lang="ts">
import type { RunStatusMeta } from '~/utils/dashboard'
import type { RunStatus, RunStepStatus } from '#shared/utils/status'
import { stripAnsi } from '#shared/utils/ansi'
import { computed, ref, watch, nextTick } from 'vue'
import { RUN_STATUS_META, runDuration, timeAgo } from '~/utils/dashboard'
import { useNow } from '~/composables/useNow'
import { useResizableHeight } from '~/composables/useResizableHeight'
import { useStickToBottom } from '~/composables/useStickToBottom'
import KStatusDot from '~/components/KStatusDot.vue'
import KStepIcon from '~/components/KStepIcon.vue'
import KResizeHandle from '~/components/KResizeHandle.vue'
import { UIcon } from '#components'

export interface RunLogRow {
  id: number
  stepId: string
  label: string
  icon: string
  color: string
  error: string | null
  status: RunStepStatus
  statusMeta: RunStatusMeta
  depth: number
  iteration: number | null
  attempt: number
  logStart: number | null
  replacedByRetry: boolean
  startedAt: string | number | Date | null
  finishedAt: string | number | Date | null
}

export interface LogRun {
  id: number
  label: string
  log: string
  rows: RunLogRow[]
  retryStarts: number[]
  live: boolean
  status: RunStatus
  startedAt: string | number | Date | null
  finishedAt: string | number | Date | null
}

const props = defineProps<{
  runs: LogRun[]
  resizable?: boolean
}>()

type SectionKey = string

// ddev and shell output carry colour codes; cut in bytes first, then clean.
function trimEdges(text: string): string {
  return stripAnsi(text).replace(/^\n+|\n+$/g, '')
}

interface LogSection {
  key: SectionKey
  row: RunLogRow | null
  retry?: boolean
  text: string
}

const preludeKey = (run: LogRun): SectionKey => `${run.id}:prelude`
const encoder = new TextEncoder()
const decoder = new TextDecoder()

interface CachedRunSections {
  log: string
  cutsKey: string
  clamped: boolean
  lastStartChar: number
  prefix: LogSection[]
  sections: LogSection[]
}

const sectionCache = new Map<number, CachedRunSections>()

function runCutsKey(run: LogRun): string {
  return `${run.rows.map(r => `${r.id}:${r.logStart ?? 0}`).join(',')}|${run.retryStarts.join(',')}`
}

// Clamped: the steps poll can deliver a row whose offset points past the log read in the same tick.
function runSections(run: LogRun): LogSection[] {
  if (!run.rows.length && !run.retryStarts.length) return [{ key: preludeKey(run), row: null, text: run.log }]
  const cutsKey = runCutsKey(run)
  const cached = sectionCache.get(run.id)
  if (cached && cached.cutsKey === cutsKey) {
    if (cached.log === run.log) {
      return cached.sections.map((s, i) => i === 0 ? s : { ...s, row: run.rows.find(r => r.id === s.row?.id) ?? s.row })
    }
    if (!cached.clamped && run.log.startsWith(cached.log)) {
      const last = cached.sections.at(-1)!
      const lastRow = run.rows.find(r => r.id === last.row?.id) ?? last.row
      const sections = [
        ...cached.prefix.map((s, i) => i === 0 ? s : { ...s, row: run.rows.find(r => r.id === s.row?.id) ?? s.row }),
        { ...last, row: lastRow, text: trimEdges(run.log.slice(cached.lastStartChar)) },
      ]
      sectionCache.set(run.id, { ...cached, log: run.log, sections })
      return sections
    }
  }
  const bytes = encoder.encode(run.log)
  const clamped = [...run.rows.map(r => r.logStart ?? 0), ...run.retryStarts].some(start => start > bytes.length)
  const cuts = [
    ...run.retryStarts.map(start => ({ key: `${run.id}:retry:${start}`, row: null, start: Math.min(start, bytes.length), order: -1 })),
    ...run.rows.map(r => ({ key: `${run.id}:${r.id}`, row: r, start: Math.min(r.logStart ?? 0, bytes.length), order: r.id })),
  ].sort((a, b) => a.start - b.start || a.order - b.order)
  const sections: LogSection[] = [
    { key: preludeKey(run), row: null, text: trimEdges(decoder.decode(bytes.subarray(0, cuts[0]!.start))) },
    ...cuts.map((cut, i) => ({
      key: cut.key,
      row: cut.row,
      retry: !cut.row,
      text: trimEdges(decoder.decode(bytes.subarray(cut.start, cuts[i + 1]?.start ?? bytes.length))),
    })),
  ]
  const lastStartChar = decoder.decode(bytes.subarray(0, cuts.at(-1)!.start)).length
  sectionCache.set(run.id, {
    log: run.log,
    cutsKey,
    clamped,
    lastStartChar,
    prefix: sections.slice(0, -1),
    sections,
  })
  return sections
}

const groups = computed(() => {
  const activeIds = new Set(props.runs.map(r => r.id))
  for (const id of sectionCache.keys()) {
    if (!activeIds.has(id)) sectionCache.delete(id)
  }
  return props.runs.map(run => ({ run, sections: runSections(run) }))
})
const sections = computed(() => groups.value.flatMap(g => g.sections))
const showRunHeaders = computed(() => props.runs.length > 1)
const live = computed(() => props.runs.some(r => r.live))

function sectionStatusMeta(g: { run: LogRun, sections: LogSection[] }, seg: LogSection) {
  if (seg.row) return seg.row.statusMeta
  const next = g.sections[g.sections.indexOf(seg) + 1]
  // Ended in a retry before any step: it failed or was cancelled, and the run no longer says which.
  if (next?.retry) return RUN_STATUS_META.cancelled
  if (next) return RUN_STATUS_META.success
  if (g.run.live) return RUN_STATUS_META.running
  return RUN_STATUS_META[g.run.status]
}
const now = useNow()
// A retry records no start time, so its preparation shows none.
function sectionDuration(run: LogRun, seg: LogSection) {
  if (seg.row) return runDuration(seg.row.startedAt, seg.row.finishedAt, now.value)
  if (seg.retry) return ''
  return runDuration(run.startedAt, run.rows[0]?.startedAt ?? run.finishedAt, now.value)
}
function sectionLabel(seg: LogSection) {
  return seg.row?.label ?? (seg.retry ? 'Retry' : 'Preparation')
}
function sectionIcon(seg: LogSection) {
  return seg.row?.icon ?? (seg.retry ? 'i-lucide-rotate-ccw' : 'i-lucide-container')
}

const { el: container, height: logHeight, startResize } = useResizableHeight(160)
const { stick, onScroll } = useStickToBottom(container, () => props.runs.map(r => r.log.length).join())

const collapsed = ref(new Set<SectionKey>())
function toggleCollapsed(key: SectionKey) {
  const next = new Set(collapsed.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  collapsed.value = next
}

// Collapsed once when it shows up as replaced, so a user who opens it keeps it open.
const seenReplaced = new Set<SectionKey>()
watch(sections, (list) => {
  const fresh = list.filter(s => s.row?.replacedByRetry && !seenReplaced.has(s.key)).map(s => s.key)
  if (!fresh.length) return
  for (const key of fresh) seenReplaced.add(key)
  collapsed.value = new Set([...collapsed.value, ...fresh])
}, { immediate: true })

const activeKey = ref<SectionKey | null>(null)
function updateActive() {
  const node = container.value
  if (!node) return
  if (stick.value || (live.value && node.scrollHeight <= node.clientHeight)) {
    activeKey.value = sections.value[sections.value.length - 1]?.key ?? null
    return
  }
  const pos = node.scrollTop + 60
  let current = sections.value[0]?.key ?? null
  for (const seg of sections.value) {
    const el = anchors.get(seg.key)
    if (el && el.offsetTop <= pos) current = seg.key
  }
  activeKey.value = current
}
function handleScroll() {
  onScroll()
  updateActive()
}
// A log too short to scroll fires no scroll events, so recompute on section changes.
watch(sections, async () => {
  await nextTick()
  updateActive()
}, { immediate: true })

const anchors = new Map<SectionKey, HTMLElement>()
function setAnchor(key: SectionKey, el: unknown) {
  if (el instanceof HTMLElement) anchors.set(key, el)
  else anchors.delete(key)
}

// Unpin first (a live run would yank the view back down). scrollTo on the
// container, not scrollIntoView, which would also scroll the page.
function jumpTo(key: SectionKey) {
  const target = anchors.get(key)
  if (!container.value || !target) return
  if (collapsed.value.has(key)) toggleCollapsed(key)
  stick.value = false
  container.value.scrollTo({ top: target.offsetTop })
  activeKey.value = key
}
</script>

<template>
  <div
    class="flex flex-col lg:flex-row lg:flex-wrap"
    :style="{ '--log-h': logHeight ? `${logHeight}px` : '37.5rem' }"
  >
    <nav class="k-scrollbar-none order-2 hidden max-h-(--log-h) w-60 flex-none overflow-y-auto border-l border-muted lg:block">
      <ul
        v-for="(g, gi) in groups"
        :key="g.run.id"
        class="py-1.5"
        :class="gi ? 'border-t border-muted' : ''"
      >
        <li v-if="showRunHeaders">
          <button
            type="button"
            class="flex w-full cursor-pointer items-center gap-2 px-3.5 pb-1 pt-1.5 text-left"
            @click="jumpTo(preludeKey(g.run))"
          >
            <span class="min-w-0 flex-1 truncate text-xs tabular-nums text-dimmed">{{ g.run.label }} #{{ g.run.id }}</span>
            <KStatusDot
              :color="RUN_STATUS_META[g.run.status].dot"
              :size="5"
            />
          </button>
        </li>
        <li
          v-for="seg in g.sections"
          :key="seg.key"
        >
          <button
            type="button"
            class="relative flex w-full cursor-pointer items-center gap-2 px-3.5 py-1.5 text-left transition-colors hover:bg-hover"
            :class="activeKey === seg.key || seg.row?.status === 'running' ? 'bg-hover' : ''"
            :style="seg.row?.depth ? { paddingLeft: `${14 + seg.row.depth * 14}px` } : undefined"
            @click="jumpTo(seg.key)"
          >
            <span
              v-if="activeKey === seg.key"
              class="absolute inset-y-1 left-0 w-0.5 rounded-full"
              :style="{ background: sectionStatusMeta(g, seg).text }"
            />
            <span
              class="flex min-w-0 flex-1 items-center gap-2"
              :class="seg.row?.status === 'running' ? 'text-highlighted' : seg.row?.replacedByRetry ? 'text-dimmed' : 'text-muted'"
              :style="seg.row?.status === 'failed' && !seg.row.replacedByRetry ? 'color: var(--status-error)' : undefined"
            >
              <UIcon
                :name="sectionIcon(seg)"
                class="size-3.5 flex-none"
              />
              <span class="min-w-0 truncate text-sm">{{ sectionLabel(seg) }}</span>
            </span>
            <span class="text-xs tabular-nums text-dimmed">{{ sectionDuration(g.run, seg) }}</span>
            <KStatusDot
              :color="sectionStatusMeta(g, seg).dot"
              :size="5"
            />
          </button>
        </li>
      </ul>
    </nav>

    <!-- `relative` so the anchors' offsetTop resolves against this container. -->
    <div
      ref="container"
      class="k-scrollbar-none relative order-1 max-h-(--log-h) min-w-0 flex-1 overflow-y-auto"
      @scroll="handleScroll"
    >
      <template
        v-for="(g, gi) in groups"
        :key="g.run.id"
      >
        <div
          v-if="showRunHeaders"
          class="flex items-center gap-2 px-4.5 pb-1.5 pt-3"
          :class="gi ? 'border-t border-muted' : ''"
        >
          <span class="truncate text-xs tabular-nums text-muted">{{ g.run.label }} #{{ g.run.id }}</span>
          <span class="flex-none text-xs tabular-nums text-dimmed">· <span :style="{ color: RUN_STATUS_META[g.run.status].text }">{{ RUN_STATUS_META[g.run.status].label.toLowerCase() }}</span> · {{ timeAgo(g.run.startedAt) }}</span>
        </div>
        <section
          v-for="(seg, i) in g.sections"
          :key="seg.key"
          :ref="el => setAnchor(seg.key, el)"
          :class="i || (gi && !showRunHeaders) ? 'border-t border-muted' : ''"
        >
          <header
            class="sticky top-0 z-10 flex cursor-pointer select-none items-center gap-3 bg-default px-4.5 py-3"
            @click="toggleCollapsed(seg.key)"
          >
            <span
              v-if="activeKey === seg.key"
              class="absolute inset-y-2.5 left-0 w-0.5 rounded-full"
              :style="{ background: sectionStatusMeta(g, seg).text }"
            />
            <KStepIcon
              :icon="sectionIcon(seg)"
              :size="30"
              :radius="7"
              :color="seg.row?.color ?? 'var(--text-dimmed)'"
            />
            <div class="min-w-0 flex-1">
              <div class="flex items-baseline gap-2">
                <span class="truncate text-sm text-highlighted">{{ sectionLabel(seg) }}</span>
                <span
                  v-if="seg.row"
                  class="text-xs tabular-nums text-dimmed"
                >{{ seg.row.stepId }}</span>
                <span
                  v-if="seg.row && seg.row.iteration !== null"
                  class="text-xs tabular-nums text-dimmed"
                >#{{ seg.row.iteration + 1 }}</span>
                <span
                  v-if="seg.row && seg.row.attempt > 1"
                  class="text-xs text-(--status-orange)"
                >{{ seg.row.attempt }} attempts</span>
                <span
                  v-if="seg.row?.replacedByRetry"
                  class="text-xs text-dimmed"
                >replaced by retry</span>
              </div>
              <p
                v-if="seg.row?.error"
                class="truncate text-xs"
                style="color: var(--status-error)"
              >
                {{ seg.row.error }}
              </p>
            </div>
            <span class="flex flex-none items-center gap-2 lg:hidden">
              <span class="text-xs tabular-nums text-dimmed">{{ sectionDuration(g.run, seg) }}</span>
              <KStatusDot
                :color="sectionStatusMeta(g, seg).dot"
                :size="5"
              />
            </span>
            <UIcon
              name="i-lucide-chevron-down"
              class="size-3.5 flex-none text-dimmed transition-transform"
              :class="collapsed.has(seg.key) ? '-rotate-90' : ''"
            />
          </header>
          <pre
            v-if="seg.text && !collapsed.has(seg.key)"
            class="k-mono whitespace-pre-wrap break-words px-4.5 pb-3.5 text-xs leading-loose text-muted"
          >{{ seg.text }}</pre>
          <p
            v-else-if="seg.row?.status === 'running' && !collapsed.has(seg.key)"
            class="px-4.5 pb-3.5 text-xs text-dimmed"
          >
            …
          </p>
        </section>
        <p
          v-if="!g.run.log"
          class="px-4.5 py-4 text-xs text-dimmed"
        >
          …
        </p>
      </template>
    </div>
    <KResizeHandle
      v-if="resizable"
      class="order-3 w-full border-t border-muted"
      @start="startResize"
    />
  </div>
</template>
