<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { SEVERITY_COLOR, severityMeta } from '~/utils/dashboard'

const props = defineProps<{
  issues: ProjectIssue[]
}>()

const bands = computed(() => (['critical', 'high', 'moderate', 'low', 'unknown'] as Severity[]).flatMap((severity) => {
  const count = props.issues.filter(i => i.severity === severity).length
  return count ? [{ severity, count, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] }] : []
}))
const only = computed(() => bands.value.length === 1 ? bands.value[0]! : null)
const hovered = ref<Severity | null>(null)
const legend = computed(() => (['critical', 'high', 'moderate', 'low'] as Severity[])
  .map(severity => bands.value.find(b => b.severity === severity) ?? { severity, count: 0, label: severityMeta(severity).label, color: SEVERITY_COLOR[severity] })
  .concat(bands.value.filter(b => b.severity === 'unknown')))
const focused = computed(() => props.issues.length ? legend.value.find(b => b.severity === hovered.value) ?? null : null)
const arcs = computed(() => {
  const total = props.issues.length
  const gap = bands.value.length > 1 ? 1.5 : 0
  let start = 0
  return bands.value.map((b) => {
    const share = b.count / total * 100
    const length = Math.max(share - gap, 0.5)
    const arc = { ...b, dash: `${length} ${100 - length}`, offset: -start }
    start += share
    return arc
  })
})
</script>

<template>
  <div class="flex items-center gap-8">
    <div class="relative my-4 size-28 flex-none">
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
          :key="a.severity"
          cx="18"
          cy="18"
          r="15.9155"
          fill="none"
          :stroke-width="hovered === a.severity ? 4.5 : 3.5"
          :stroke="a.color"
          :stroke-dasharray="a.dash"
          :stroke-dashoffset="a.offset"
          :opacity="hovered && hovered !== a.severity ? 0.35 : 1"
          class="cursor-pointer transition-[opacity,stroke-width]"
          @mouseenter="hovered = a.severity"
          @mouseleave="hovered = null"
        />
      </svg>
      <span class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <span
          class="text-2xl font-semibold leading-none text-highlighted"
          :style="{ color: (focused ?? only)?.color ?? (issues.length ? undefined : 'var(--primary)') }"
        >{{ focused ? focused.count : issues.length }}</span>
        <span class="mt-1 text-xs text-muted">{{ focused ? focused.label : issues.length === 1 ? 'Issue' : 'Issues' }}</span>
      </span>
    </div>
    <ul class="flex min-w-0 flex-1 flex-col gap-1 text-sm">
      <li
        v-for="b in legend"
        :key="b.severity"
        class="flex items-center gap-2 transition-opacity"
        :class="[focused && focused.severity !== b.severity ? 'opacity-40' : '', issues.length ? 'cursor-pointer' : '']"
        @mouseenter="hovered = b.severity"
        @mouseleave="hovered = null"
      >
        <span
          class="size-1.5 rounded-full"
          :style="{ background: b.color }"
        />
        <span class="flex-1 text-toned">{{ b.label }}</span>
        <span class="text-highlighted">{{ b.count }}</span>
      </li>
    </ul>
  </div>
</template>
