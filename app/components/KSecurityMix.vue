<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import { UTooltip } from '#components'
import { SEVERITY_COLOR, severityMeta } from '~/utils/dashboard'

const props = defineProps<{ issues: ProjectIssue[], max: number }>()

const ORDER: Severity[] = ['critical', 'high', 'moderate', 'low', 'unknown']
const bands = computed(() => ORDER.flatMap((severity) => {
  const count = props.issues.filter(i => i.severity === severity).length
  return count ? [{ severity, count }] : []
}))
</script>

<template>
  <div
    class="flex h-4 gap-px"
    :style="{ width: `${Math.max(4, issues.length / max * 100)}%` }"
  >
    <UTooltip
      v-for="(b, i) in bands"
      :key="b.severity"
      :text="`${b.count} ${severityMeta(b.severity).label}`"
      :content="{ side: 'top' }"
    >
      <span
        class="group/band flex items-center"
        :style="{ flexGrow: b.count, flexBasis: 0 }"
      >
        <span
          class="h-1.5 w-full transition-[height] group-hover/band:h-2"
          :class="[i === 0 && 'rounded-l-full', i === bands.length - 1 && 'rounded-r-full']"
          :style="{ background: SEVERITY_COLOR[b.severity] }"
        />
      </span>
    </UTooltip>
  </div>
</template>
