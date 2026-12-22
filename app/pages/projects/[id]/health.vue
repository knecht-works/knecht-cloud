<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import type { ProjectIssue } from '@knecht-works/bote'
import { useRoute } from '#imports'
import { useKeptFetch } from '~/composables/useKeptFetch'
import { useProjectSecurity } from '~/composables/useProjectSecurity'
import KHealthCard from '~/components/KHealthCard.vue'
import KProjectSecurity from '~/components/KProjectSecurity.vue'
import KSecurityDonut from '~/components/KSecurityDonut.vue'

const id = Number(useRoute().params.id)
const [{ data: security, status: securityStatus }, { data: health }] = await Promise.all([
  useProjectSecurity(id),
  useKeptFetch(`/api/projects/${id}/health`, { key: `project-health:${id}` }),
])

const shown = ref<ProjectIssue[]>()
const table = useTemplateRef('table')
const dependencies = computed(() => health.value?.dependencies.filter(d => d.key !== 'database') ?? [])
</script>

<template>
  <div>
    <div class="mb-8 grid grid-cols-1 gap-3 lg:grid-cols-2 xl:flex">
      <KHealthCard
        v-for="d in dependencies"
        :key="d.key"
        :dependency="d"
        class="xl:flex-1"
      />
      <div
        v-if="security?.plan"
        class="k-card flex min-w-0 items-center px-4.5 py-4 xl:flex-1"
      >
        <KSecurityDonut
          class="w-full"
          :issues="security.plan.issues"
          :shown="shown"
          @isolate="table?.isolateSeverity($event)"
        />
      </div>
    </div>
    <KProjectSecurity
      ref="table"
      :project-id="id"
      :security="security"
      :failed="securityStatus === 'error'"
      @shown="shown = $event"
    />
  </div>
</template>
