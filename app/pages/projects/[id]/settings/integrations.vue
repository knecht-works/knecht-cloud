<script setup lang="ts">
import { useRoute } from '#imports'
import { useProject } from '~/composables/useProjects'
import { useIntegrations } from '~/composables/useIntegrations'
import { computed } from 'vue'
import KEmptyState from '~/components/KEmptyState.vue'
import KProjectLinkPanel from '~/components/KProjectLinkPanel.vue'

const id = Number(useRoute().params.id)

const { data: project } = await useProject(id)

const { data: integrations, status } = await useIntegrations()
const linkableIntegrations = computed(() =>
  integrations.value.filter(i => i.configured).flatMap(i => i.link ? [{ ...i, link: i.link }] : []))
</script>

<template>
  <div
    v-if="project"
    class="flex flex-col gap-4.5"
  >
    <KProjectLinkPanel
      v-for="i in linkableIntegrations"
      :key="i.id"
      :project-id="id"
      :integration="i"
      :model-value="project.links[i.id] ?? null"
      :name="project.linkNames[i.id] ?? null"
    />

    <KEmptyState
      v-if="status === 'success' && !linkableIntegrations.length"
      icon="i-lucide-plug"
      class="k-card"
      action-label="Open integrations"
      action-to="/settings/integrations"
    >
      No integration to link yet. Connect Jira, Linear or Plane in the settings first.
    </KEmptyState>
  </div>
</template>
