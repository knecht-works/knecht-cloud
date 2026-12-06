<script setup lang="ts">
import { computed } from 'vue'
import type { Severity } from '@knecht-works/bote'
import { isAlert, type ProjectSecurity } from '#shared/utils/security'
import { severityMeta } from '~/utils/dashboard'
import KSecurityFixButton from '~/components/KSecurityFixButton.vue'
import { NuxtLink, UIcon } from '#components'

const props = defineProps<{ projectId: number, security: ProjectSecurity | null | undefined }>()

const alerts = computed(() => {
  const plan = props.security?.plan
  if (!plan) return []
  return plan.issues.filter(i => isAlert(i.severity, props.security!.checks.minSeverity))
})
const fixable = computed(() => {
  const closable = new Set(props.security?.plan?.closable ?? [])
  return alerts.value.filter(i => closable.has(i.id)).length
})
const counts = computed(() => {
  const by = new Map<Severity, number>()
  for (const i of alerts.value) by.set(i.severity, (by.get(i.severity) ?? 0) + 1)
  return [...by].map(([severity, count]) => `${count} ${severityMeta(severity).label}`)
})
</script>

<template>
  <div
    v-if="alerts.length"
    class="k-card flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4"
    style="border-color: var(--status-error)"
  >
    <UIcon
      name="i-lucide-shield-alert"
      class="size-5 flex-none"
      :style="{ color: severityMeta(alerts[0]!.severity).text }"
    />
    <NuxtLink
      :to="`/projects/${projectId}/health`"
      class="group min-w-0 flex-1"
    >
      <p class="text-sm font-medium text-highlighted">
        {{ alerts.length }} security {{ alerts.length === 1 ? 'issue' : 'issues' }}
      </p>
      <p class="text-xs text-dimmed transition-colors group-hover:text-muted">
        {{ [...counts, fixable === alerts.length ? 'all fixable by updating' : `${fixable} fixable by updating`].join(' · ') }}
      </p>
    </NuxtLink>
    <KSecurityFixButton
      v-if="fixable"
      class="flex-none"
      :project-id="projectId"
      :security="security!"
      neutral
    />
  </div>
</template>
