<script setup lang="ts">
import { useFetch, useRoute } from '#imports'
import { useProjectSecurity } from '~/composables/useProjectSecurity'
import KHealthCard from '~/components/KHealthCard.vue'
import KProjectSecurity from '~/components/KProjectSecurity.vue'

const id = Number(useRoute().params.id)
const [{ data: security, status: securityStatus }, { data: health }] = await Promise.all([
  useProjectSecurity(id),
  useFetch(`/api/projects/${id}/health`),
])
</script>

<template>
  <KProjectSecurity
    :project-id="id"
    :security="security"
    :failed="securityStatus === 'error'"
  >
    <div
      v-if="health?.dependencies.length"
      class="k-card divide-y divide-muted"
    >
      <KHealthCard
        v-for="d in health.dependencies"
        :key="d.key"
        :dependency="d"
      />
    </div>
  </KProjectSecurity>
</template>
