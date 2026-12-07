<script setup lang="ts">
import { computed } from 'vue'
import type { Severity } from '@knecht-works/bote'
import { isAlert, type ProjectSecurity } from '#shared/utils/security'
import { severityMeta } from '~/utils/dashboard'
import KSecurityFixButton from '~/components/KSecurityFixButton.vue'
import KAlertBanner from '~/components/KAlertBanner.vue'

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
  <KAlertBanner
    v-if="alerts.length"
    icon="i-lucide-shield-alert"
    :icon-color="severityMeta(alerts[0]!.severity).text"
    :title="`${alerts.length} security ${alerts.length === 1 ? 'issue' : 'issues'}`"
    :to="`/projects/${projectId}/health`"
  >
    {{ [...counts, fixable === alerts.length ? 'all fixable by updating' : `${fixable} fixable by updating`].join(' · ') }}
    <template
      v-if="fixable"
      #actions
    >
      <KSecurityFixButton
        :project-id="projectId"
        :security="security!"
        neutral
      />
    </template>
  </KAlertBanner>
</template>
