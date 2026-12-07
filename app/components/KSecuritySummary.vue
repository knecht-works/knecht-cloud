<script setup lang="ts">
import { computed } from 'vue'
import { NuxtLink, UIcon, UTooltip } from '#components'
import type { ProjectSecurity, SecurityPlanView } from '#shared/utils/security'
import KSecurityDonut from '~/components/KSecurityDonut.vue'
import KSecurityFixButton from '~/components/KSecurityFixButton.vue'

const props = defineProps<{
  projectId: number
  security: ProjectSecurity
  plan: SecurityPlanView
  status: string
  checkedAt: string
}>()

const fixable = computed(() => !!props.plan.closable.length)
const stayOpenCount = computed(() => {
  const closable = new Set(props.plan.closable)
  return props.plan.issues.filter(i => !closable.has(i.id)).length
})
</script>

<template>
  <div class="k-card p-4.5">
    <div class="mb-2 flex items-start justify-between gap-3" :class="!fixable && 'mb-4'">
      <UTooltip
        :text="checkedAt"
        :disabled="!checkedAt"
      >
        <span class="flex items-center gap-1.5 text-xs text-dimmed">
          <UIcon
            v-if="security.planning"
            name="i-lucide-loader-circle"
            class="size-3 animate-spin motion-reduce:animate-none"
          />
          {{ status }}
        </span>
      </UTooltip>
      <KSecurityFixButton
        v-if="fixable"
        :project-id="projectId"
        :security="security"
        neutral
      />
    </div>
    <KSecurityDonut :issues="plan.issues" />
    <div
      v-if="stayOpenCount"
      class="mt-6 grid grid-cols-2 gap-2"
    >
      <div class="rounded-md border border-muted px-3 py-2">
        <span class="block text-lg font-semibold text-primary">{{ plan.issues.length - stayOpenCount }}</span>
        <span class="text-xs text-dimmed">Fixable by update</span>
      </div>
      <div class="rounded-md border border-muted px-3 py-2">
        <span class="block text-lg font-semibold text-highlighted">{{ stayOpenCount }}</span>
        <span class="text-xs text-dimmed">Not updatable</span>
      </div>
    </div>
    <div
      v-if="security.automation"
      class="mt-6 flex text-xs"
    >
      <p
        class="flex min-w-0 items-center gap-1.5 text-dimmed"
        title="Runs when new advisories come in"
      >
        <UIcon
          name="i-lucide-zap"
          class="size-3.5 flex-none"
        />
        <span class="truncate">Connected with "<NuxtLink
          :to="`/workflows/${security.automation.workflowId}`"
          class="text-toned transition-colors hover:text-highlighted"
        >{{ security.automation.workflowName }}</NuxtLink>" workflow</span>
      </p>
    </div>
  </div>
</template>
