<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { SEVERITY_COLOR } from '~/utils/dashboard'

const props = defineProps<{ issues: ProjectIssue[], faded?: string[] }>()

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
  <div class="flex flex-col gap-1.5">
    <component
      :is="safeHref(i.url) ? 'a' : 'div'"
      v-for="i in sorted"
      :key="i.id"
      :href="safeHref(i.url)"
      :target="safeHref(i.url) ? '_blank' : undefined"
      :rel="safeHref(i.url) ? 'noopener' : undefined"
      class="flex min-w-0 items-center gap-2 text-xs text-toned transition-colors"
      :class="[faded(i) ? 'opacity-60' : '', safeHref(i.url) ? 'hover:text-highlighted' : '']"
    >
      <span
        class="size-1.5 flex-none rounded-full"
        :style="{ background: SEVERITY_COLOR[i.severity] }"
      />
      <span class="truncate">{{ i.title }}</span>
      <span class="flex-none text-dimmed">{{ i.id }}</span>
    </component>
  </div>
</template>
