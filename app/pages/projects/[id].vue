<script setup lang="ts">
import { useRoute } from '#imports'
import { useProject } from '~/composables/useProjects'
import KEmptyState from '~/components/KEmptyState.vue'
import KProjectHeader from '~/components/KProjectHeader.vue'
import { NuxtPage } from '#components'

const id = Number(useRoute().params.id)

// Not awaited, or the tab below would start loading only after the project. The header waits for it.
const { error } = useProject(id)
</script>

<template>
  <KEmptyState
    v-if="error"
    icon="i-lucide-box"
    class="k-card"
    action-label="Back to projects"
    action-to="/projects"
  >
    {{ error.status === 404 ? 'Project not found.' : 'Could not load this project.' }}
  </KEmptyState>
  <div v-else>
    <KProjectHeader :project-id="id" />
    <NuxtPage />
  </div>
</template>
