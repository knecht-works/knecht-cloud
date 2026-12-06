<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { SEVERITY_COLOR } from '~/utils/dashboard'

const props = defineProps<{ issues: ProjectIssue[], faded?: string[] }>()

const RANK: Record<Severity, number> = { critical: 0, high: 1, moderate: 2, low: 3, unknown: 4 }
const faded = (i: ProjectIssue) => props.faded?.includes(i.id) ? 1 : 0
const sorted = computed(() => props.issues.toSorted((a, b) => faded(a) - faded(b) || RANK[a.severity] - RANK[b.severity]))
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <a
      v-for="i in sorted"
      :key="i.id"
      :href="i.url"
      target="_blank"
      rel="noopener"
      class="flex min-w-0 items-center gap-2 text-xs text-toned transition-colors hover:text-highlighted"
      :class="faded(i) ? 'opacity-60' : ''"
    >
      <span
        class="size-1.5 flex-none rounded-full"
        :style="{ background: SEVERITY_COLOR[i.severity] }"
      />
      <span class="truncate">{{ i.title }}</span>
      <span class="flex-none text-dimmed">{{ i.id }}</span>
    </a>
  </div>
</template>
