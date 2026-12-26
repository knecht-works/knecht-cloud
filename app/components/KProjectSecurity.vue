<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import KSpinner from '~/components/KSpinner.vue'
import KLink from '~/components/KLink.vue'
import { UIcon, UTooltip } from '#components'
import type { ProjectIssue, Severity } from '@knecht-works/bote'
import type { ProjectSecurity } from '#shared/utils/security'
import KEmptyState from '~/components/KEmptyState.vue'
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

const binaryLockfile = computed(() => plan.value?.problems.find(p => p.file === 'bun.lockb'))
const checkFailed = computed(() => props.failed || (!!props.security?.error && !plan.value))
const checking = computed(() => !checkFailed.value && !plan.value)
const empty = computed(() => {
  if (checkFailed.value) return 'Could not check for security issues.'
  if (!plan.value) return ''
  if (!plan.value.lockfiles.length) return binaryLockfile.value?.message ?? 'No lockfile on the default branch.'
  if (plan.value.issues.length) return ''
  return 'No known security issues.'
})
const clean = computed(() => !props.failed && summary.value && !plan.value!.issues.length)
const npmMissing = computed(() => {
  const checks = props.security?.checks
  if (!checks?.npm || !plan.value?.lockfiles.length || binaryLockfile.value || plan.value.lockfiles.some(l => l.ecosystem === 'npm')) return ''
  return `No package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock in ${checks.npmDir ? `${checks.npmDir}/` : 'the repository root'}.`
})
</script>

<template>
  <div class="min-w-0">
    <KEmptyState
      v-if="checking"
      knecht="working"
      class="k-card"
    >
      Knecht is checking the lockfiles.
    </KEmptyState>
    <KEmptyState
      v-else-if="clean"
      knecht="dancing"
      class="k-card"
    >
      {{ empty }}
    </KEmptyState>
    <KEmptyState
      v-else-if="empty"
      icon="i-lucide-shield-question"
      class="k-card"
    >
      {{ empty }}
    </KEmptyState>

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
              <KSpinner
                v-if="security.planning"
                class="size-3"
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
        class="mt-3 text-sm text-dimmed"
      >
        {{ p.file }} could not be read: {{ p.message }}
      </p>
    </template>
    <p
      v-if="npmMissing"
      class="mt-3 text-sm text-dimmed"
    >
      {{ npmMissing }}
    </p>
    <p
      v-if="security?.automation && summary"
      class="mt-4 flex min-w-0 items-center gap-1.5 text-xs text-dimmed"
      :title="security.automation.paused ? 'Nothing starts when new advisories come in' : 'Runs when new advisories come in'"
    >
      <UIcon
        :name="security.automation.paused ? 'i-lucide-pause' : 'i-lucide-zap'"
        class="size-3.5 flex-none"
      />
      <span class="truncate">Connected with "<KLink :to="`/workflows/${security.automation.workflowId}`">{{ security.automation.workflowName }}</KLink>" workflow{{ security.automation.paused ? ', which is paused' : '' }}</span>
    </p>
  </div>
</template>
