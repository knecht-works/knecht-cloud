<script setup lang="ts">
import { liveTopics } from '#shared/utils/live-topics'
import { useRoute, navigateTo } from '#imports'
import { useProject } from '~/composables/useProjects'
import { invalidate } from '~/composables/useLiveTopics'
import KEmptyState from '~/components/KEmptyState.vue'
import KProjectHeader from '~/components/KProjectHeader.vue'
import { NuxtPage } from '#components'

const id = Number(useRoute().params.id)

// Not awaited, or the tab below would start loading only after the project. The header waits for it.
const { error } = useProject(id)

async function onRunStarted(runId: number) {
  await invalidate(liveTopics.runs)
  await navigateTo({ path: `/projects/${id}/sessions`, query: { run: String(runId) } })
}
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
    <KProjectHeader
      :project-id="id"
      @run-started="onRunStarted"
    />
    <NuxtPage />
  </div>
</template>
