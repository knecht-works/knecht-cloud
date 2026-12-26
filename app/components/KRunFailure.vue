<script setup lang="ts">
import type { SessionRun } from '~/utils/session'
import { computed } from 'vue'
import { runFailureLine } from '~/utils/session'
import KSpinner from '~/components/KSpinner.vue'
import { UButton } from '#components'
import KAlertBanner from '~/components/KAlertBanner.vue'

const props = defineProps<{ run: SessionRun }>()

const diagnosis = computed(() => props.run.failureDiagnosis)
</script>

<template>
  <KAlertBanner icon="i-lucide-triangle-alert">
    <KSpinner
      v-if="diagnosis?.state === 'pending'"
      class="mr-1 inline-block size-3 align-[-1px]"
    />{{ runFailureLine(run) }}
    <template
      v-if="diagnosis?.state === 'done' && diagnosis.steps.length && run.workflowId"
      #actions
    >
      <UButton
        v-for="s in diagnosis.steps"
        :key="s.id"
        :to="{ path: `/workflows/${run.workflowId}`, query: { step: s.stepId } }"
        :label="`Open step ${s.label}`"
        color="neutral"
        size="sm"
      />
    </template>
  </KAlertBanner>
</template>
