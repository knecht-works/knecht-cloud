<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { SEVERITY_COLOR, severityMeta } from '~/utils/dashboard'

const props = defineProps<{
  issues: ProjectIssue[]
  shown?: ProjectIssue[]
}>()
defineEmits<{ isolate: [severity: Severity] }>()

const visible = computed(() => props.shown ?? props.issues)

const bands = computed(() => (['critical', 'high', 'moderate', 'low', 'unknown'] as Severity[]).flatMap((severity) => {
  const count = props.issues.filter(i => i.severity === severity).length
  const shown = visible.value.filter(i => i.severity === severity).length
  return count ? [{ severity, count, shown, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] }] : []
}))
const only = computed(() => bands.value.length === 1 ? bands.value[0]! : null)
const hovered = ref<Severity | null>(null)
const legend = computed(() => (['critical', 'high', 'moderate', 'low'] as Severity[])
  .map(severity => bands.value.find(b => b.severity === severity) ?? { severity, count: 0, shown: 0, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] })
  .concat(bands.value.filter(b => b.severity === 'unknown')))
const focused = computed(() => props.issues.length ? legend.value.find(b => b.severity === hovered.value) ?? null : null)
const arcs = computed(() => {
  const total = props.issues.length
  const gap = bands.value.length > 1 ? 1.5 : 0
  let start = 0
  return bands.value.flatMap((b) => {
    const share = b.count / total * 100
    const length = Math.max(share - gap, 0.5)
    const lit = length * b.shown / b.count
    const parts = [
      { ...b, key: b.severity, length: lit, offset: -start, dimmed: false },
      { ...b, key: `${b.severity}-hidden`, length: length - lit, offset: -start - lit, dimmed: true },
    ]
    start += share
    return parts.filter(p => p.length > 0).map(p => ({ ...p, dash: `${p.length} ${100 - p.length}` }))
  })
})
</script>

<template>
  <div class="@container">
    <div class="flex items-center gap-3.5 @3xs:gap-5 @xs:gap-6">
      <div class="relative size-20 flex-none @3xs:size-24">
        <svg
          viewBox="0 0 36 36"
          class="size-full -rotate-90"
          aria-hidden="true"
        >
          <circle
            v-if="!arcs.length"
            cx="18"
            cy="18"
            r="15.9155"
            fill="none"
            stroke-width="3.5"
            stroke="var(--primary)"
          />
          <circle
            v-for="a in arcs"
            :key="a.key"
            cx="18"
            cy="18"
            r="15.9155"
            fill="none"
            :stroke-width="hovered === a.severity ? 4.5 : 3.5"
            :stroke="a.color"
            :stroke-dasharray="a.dash"
            :stroke-dashoffset="a.offset"
            :opacity="a.dimmed ? 0.2 : hovered && hovered !== a.severity ? 0.35 : 1"
            class="cursor-pointer transition-[opacity,stroke-width]"
            @mouseenter="hovered = a.severity"
            @mouseleave="hovered = null"
            @click="$emit('isolate', a.severity)"
          />
        </svg>
        <span class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            class="text-lg font-semibold leading-none"
            :class="focused && !focused.shown ? 'text-dimmed' : 'text-highlighted'"
            :style="{ color: focused && !focused.shown ? undefined : (focused ?? only)?.color ?? (issues.length ? undefined : 'var(--primary)') }"
          >{{ focused ? focused.shown || focused.count : visible.length }}</span>
          <span class="mt-1 text-xs text-muted">{{ focused ? focused.label : visible.length < issues.length ? `of ${issues.length}` : issues.length === 1 ? 'Issue' : 'Issues' }}</span>
        </span>
      </div>
      <ul class="flex min-w-0 flex-1 flex-col gap-1.5 text-2sm">
        <li
          v-for="b in legend"
          :key="b.severity"
          class="flex items-center gap-1.5 transition-opacity"
          :class="[(focused ? focused.severity !== b.severity : b.count && !b.shown) ? 'opacity-40' : '', b.count ? 'cursor-pointer' : '']"
          @mouseenter="hovered = b.severity"
          @mouseleave="hovered = null"
          @click="b.count && $emit('isolate', b.severity)"
        >
          <span
            class="size-1.5 flex-none rounded-full"
            :style="{ background: b.color }"
          />
          <span class="min-w-0 flex-1 truncate text-default">{{ b.label }}</span>
          <span class="tabular-nums text-highlighted">{{ b.shown || b.count }}<span
            v-if="b.shown && b.shown !== b.count"
            class="text-dimmed"
          > / {{ b.count }}</span></span>
        </li>
      </ul>
    </div>
  </div>
</template>
