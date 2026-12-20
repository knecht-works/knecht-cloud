<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { UIcon } from '#components'
import KStatusBadge from '~/components/KStatusBadge.vue'
import { severityMeta } from '~/utils/dashboard'

const props = defineProps<{ issues: ProjectIssue[], grid: string, faded?: string[] }>()

const RANK: Record<Severity, number> = { critical: 0, high: 1, moderate: 2, low: 3, unknown: 4 }
const faded = (i: ProjectIssue) => props.faded?.includes(i.id) ? 1 : 0
const sorted = computed(() => props.issues.toSorted((a, b) => faded(a) - faded(b) || RANK[a.severity] - RANK[b.severity]))

function safeHref(raw: string): string | undefined {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.href : undefined
  }
  catch {
    return undefined
  }
}
</script>

<template>
  <div class="flex flex-col">
    <component
      :is="safeHref(i.url) ? 'a' : 'div'"
      v-for="i in sorted"
      :key="i.id"
      :href="safeHref(i.url)"
      :target="safeHref(i.url) ? '_blank' : undefined"
      :rel="safeHref(i.url) ? 'noopener' : undefined"
      class="rounded-md px-2.5 py-2 text-sm text-default transition-colors"
      :class="[grid, faded(i) ? 'opacity-60' : '', safeHref(i.url) ? 'hover:bg-elevated' : '']"
    >
      <span class="min-w-0 truncate">{{ i.title }}</span>
      <KStatusBadge
        class="w-fit"
        :meta="severityMeta(i.severity)"
      />
      <span class="hidden truncate text-xs text-dimmed @3xl:block">{{ i.id }}</span>
      <span />
      <UIcon
        v-if="safeHref(i.url)"
        name="i-lucide-arrow-up-right"
        class="size-3.5 text-dimmed"
      />
    </component>
  </div>
</template>
