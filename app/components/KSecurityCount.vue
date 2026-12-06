<script setup lang="ts">
import { computed } from 'vue'
import type { SecuritySummary } from '#shared/utils/security'
import { severityMeta } from '~/utils/dashboard'
import { UIcon, UTooltip } from '#components'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ summary?: SecuritySummary | null }>()

const tip = computed(() => {
  const s = props.summary
  if (!s) return 'Security not checked yet'
  if (!s.issues) return 'No known security issues'
  return `${s.issues} security ${s.issues === 1 ? 'issue' : 'issues'}, ${s.closable} closed by updating`
})
</script>

<template>
  <UTooltip :text="tip">
    <span
      v-bind="$attrs"
      class="flex items-center gap-1.5"
      :style="summary?.issues && summary.severity ? { color: severityMeta(summary.severity).text } : undefined"
    >
      <UIcon
        :name="summary?.issues ? 'i-lucide-shield-alert' : 'i-lucide-shield'"
        class="size-3.5"
      />{{ summary?.issues ?? '' }}
    </span>
  </UTooltip>
</template>
