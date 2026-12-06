<script setup lang="ts">
import { computed } from 'vue'
import { UIcon, UTooltip } from '#components'
import type { ProjectSecurity } from '#shared/utils/security'
import KMascotVideo from '~/components/KMascotVideo.vue'
import KSecuritySummary from '~/components/KSecuritySummary.vue'
import KSecurityTable from '~/components/KSecurityTable.vue'
import { timeAgo } from '~/utils/dashboard'

const props = defineProps<{
  projectId: number
  security: ProjectSecurity | null | undefined
  failed: boolean
}>()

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
  <div class="grid grid-cols-1 items-start gap-4.5 xl:grid-cols-[minmax(0,1fr)_clamp(340px,26vw,560px)]">
    <div
      class="k-card min-w-0 overflow-hidden"
      :class="{ 'self-stretch': clean }"
    >
      <div
        v-if="clean"
        class="flex h-full flex-col items-center justify-center gap-4 px-5 py-10"
      >
        <KMascotVideo name="mascotDance" />
        <p class="text-2sm text-muted">
          {{ empty }}
        </p>
      </div>
      <div
        v-else-if="empty"
        class="flex items-center gap-3 px-5 py-4"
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

      <template v-else-if="plan">
        <KSecurityTable :plan="plan" />
        <p
          v-for="p in plan.problems"
          :key="p.file"
          class="border-t border-muted px-5 py-2.5 text-xs text-dimmed"
        >
          {{ p.file }} could not be read: {{ p.message }}
        </p>
      </template>
      <p
        v-if="npmMissing"
        class="border-t border-muted px-5 py-2.5 text-xs text-dimmed"
      >
        {{ npmMissing }}
      </p>
    </div>

    <aside class="grid gap-4.5 lg:grid-cols-2 xl:grid-cols-1">
      <KSecuritySummary
        v-if="plan && summary && security"
        :project-id="projectId"
        :security="security"
        :plan="plan"
        :status="status"
        :checked-at="checkedAt"
      />
      <slot />
    </aside>
  </div>
</template>
