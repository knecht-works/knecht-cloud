<script setup lang="ts">
import { ref } from 'vue'
import { liveTopics } from '#shared/utils/live-topics'
import { useRoute, navigateTo } from '#imports'
import { useProject } from '~/composables/useProjects'
import { invalidate } from '~/composables/useLiveTopics'
import KAlertBanner from '~/components/KAlertBanner.vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KProjectHeader from '~/components/KProjectHeader.vue'
import KProjectSetupModal from '~/components/KProjectSetupModal.vue'
import { NuxtPage, UButton } from '#components'

const id = Number(useRoute().params.id)

// Not awaited, or the tab below would start loading only after the project. The header waits for it.
const { data: project, error } = useProject(id)
const setupOpen = ref(false)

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
    <KAlertBanner
      v-if="project?.setup"
      tone="neutral"
      icon="i-lucide-wand-sparkles"
      title="The setup is not finished"
      class="mb-4.5"
    >
      Test the preview once, so every new session boots.
      <template #actions>
        <UButton
          label="Continue setup"
          color="neutral"
          variant="subtle"
          size="sm"
          @click="() => { setupOpen = true }"
        />
      </template>
    </KAlertBanner>
    <NuxtPage />
    <KProjectSetupModal
      v-model:open="setupOpen"
      :project-id="id"
    />
  </div>
</template>
