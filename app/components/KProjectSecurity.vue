<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { NuxtLink, UIcon, UTooltip } from '#components'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import type { ProjectSecurity } from '#shared/utils/security'
import KMascotVideo from '~/components/KMascotVideo.vue'
import KSecurityFixButton from '~/components/KSecurityFixButton.vue'
import KSecurityTable from '~/components/KSecurityTable.vue'
import { timeAgo } from '~/utils/dashboard'

const props = defineProps<{
  projectId: number
  security: ProjectSecurity | null | undefined
  failed: boolean
}>()
defineEmits<{ shown: [issues: ProjectIssue[]] }>()

const table = useTemplateRef('table')
defineExpose({ isolateSeverity: (severity: Severity) => table.value?.isolateSeverity(severity) })

const plan = computed(() => props.security?.plan ?? null)
const summary = computed(() => !!plan.value?.lockfiles.length)
const checkedAt = computed(() => props.security?.plannedAt && !props.security.planning ? new Date(props.security.plannedAt * 1000).toLocaleString() : '')
const status = computed(() => {
  if (props.security?.planning) return 'Checking…'
  if (props.security?.plannedAt) return `Checked ${timeAgo(props.security.plannedAt)}`
  return ''
})

const empty = computed(() => {
  if (props.failed || (props.security?.error && !plan.value)) return 'Could not check for security issues.'
  if (!plan.value) return 'Checking the lockfiles…'
  if (!plan.value.lockfiles.length) return 'No lockfile on the default branch.'
  if (plan.value.issues.length) return ''
  return 'No known security issues.'
})
const clean = computed(() => !props.failed && summary.value && !plan.value!.issues.length)
const npmMissing = computed(() => {
  const checks = props.security?.checks
  if (!checks?.npm || !plan.value?.lockfiles.length || plan.value.lockfiles.some(l => l.ecosystem === 'npm')) return ''
  return `No package-lock.json, pnpm-lock.yaml or yarn.lock in ${checks.npmDir ? `${checks.npmDir}/` : 'the repository root'}.`
})
</script>

<template>
  <div class="min-w-0">
    <div
      v-if="clean"
      class="k-card flex flex-col items-center justify-center gap-4 px-5 py-10"
    >
      <KMascotVideo name="mascotDance" />
      <p class="text-2sm text-muted">
        {{ empty }}
      </p>
    </div>
    <div
      v-else-if="empty"
      class="k-card flex items-center gap-3 px-5 py-4"
    >
      <p class="min-w-0 flex-1 text-2sm text-muted">
        {{ empty }}
      </p>
      <UTooltip
        v-if="!summary"
        :text="checkedAt"
        :disabled="!checkedAt"
      >
        <span class="flex flex-none items-center gap-1.5 text-xs text-dimmed">
          <UIcon
            v-if="security?.planning"
            name="i-lucide-loader-circle"
            class="size-3 animate-spin motion-reduce:animate-none"
          />
          {{ status }}
        </span>
      </UTooltip>
    </div>

    <template v-else-if="plan && security">
      <KSecurityTable
        ref="table"
        :plan="plan"
        :min-severity="security.checks.minSeverity"
        @shown="$emit('shown', $event)"
      >
        <template #actions>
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
            v-if="plan.closable.length"
            :project-id="projectId"
            :security="security"
            neutral
          />
        </template>
      </KSecurityTable>
      <p
        v-for="p in plan.problems"
        :key="p.file"
        class="mt-3 text-xs text-dimmed"
      >
        {{ p.file }} could not be read: {{ p.message }}
      </p>
    </template>
    <p
      v-if="npmMissing"
      class="mt-3 text-xs text-dimmed"
    >
      {{ npmMissing }}
    </p>
    <p
      v-if="security?.automation && summary"
      class="mt-4 flex min-w-0 items-center gap-1.5 text-xs text-dimmed"
      title="Runs when new advisories come in"
    >
      <UIcon
        name="i-lucide-zap"
        class="size-3.5 flex-none"
      />
      <span class="truncate">Connected with "<NuxtLink
        :to="`/workflows/${security.automation.workflowId}`"
        class="text-default transition-colors hover:text-highlighted"
      >{{ security.automation.workflowName }}</NuxtLink>" workflow</span>
    </p>
  </div>
</template>
