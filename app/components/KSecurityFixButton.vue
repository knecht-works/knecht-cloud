<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectSecurity } from '#shared/utils/security'
import { useSecurityFix } from '~/composables/useProjectSecurity'
import { UButton, UDropdownMenu } from '#components'

const props = defineProps<{ projectId: number, security: ProjectSecurity, neutral?: boolean, solid?: boolean }>()

const { busy, fixInSession, runWorkflow, joinWorkflow, createWorkflow } = useSecurityFix(props.projectId)

const items = computed(() => {
  const own = props.security.automation
  if (own) {
    return [
      own.paused
        ? { label: `Open paused workflow "${own.workflowName}"`, icon: 'i-lucide-pause', to: `/workflows/${own.workflowId}` }
        : { label: `Run workflow "${own.workflowName}"`, icon: 'i-lucide-play', onSelect: () => runWorkflow(own.workflowId) },
      { label: 'Fix in a new session', icon: 'i-lucide-messages-square', onSelect: fixInSession },
    ]
  }
  const shared = props.security.sharedWorkflow
  return [
    ...(shared ? [{ label: `Add to existing workflow "${shared.workflowName}"`, icon: 'i-lucide-zap', onSelect: () => joinWorkflow(shared.workflowId) }] : []),
    { label: 'Create a new update workflow', icon: 'i-lucide-plus', onSelect: createWorkflow },
    { label: 'Fix in a new session', icon: 'i-lucide-messages-square', onSelect: fixInSession },
  ]
})
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'end' }"
  >
    <UButton
      label="Fix it"
      trailing-icon="i-lucide-chevron-down"
      size="sm"
      :color="neutral ? 'neutral' : 'primary'"
      :variant="neutral && !solid ? 'subtle' : 'solid'"
      :loading="busy"
    />
  </UDropdownMenu>
</template>
