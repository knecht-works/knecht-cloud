<script setup lang="ts">
import { useSecurityFix } from '~/composables/useProjectSecurity'
import { UButton } from '#components'

const props = defineProps<{ projectId: number, neutral?: boolean }>()

const { busy, fixInSession } = useSecurityFix(props.projectId)
</script>

<template>
  <UButton
    label="Fix it"
    size="sm"
    :color="neutral ? 'neutral' : 'primary'"
    :variant="neutral ? 'outline' : 'solid'"
    :loading="busy"
    @click="fixInSession"
  />
</template>
